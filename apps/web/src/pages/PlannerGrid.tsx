import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api.js";
import { Pager } from "../components/Pager.js";
import { SegmentedTabs } from "../components/SegmentedTabs.js";
import { Sheet } from "../components/Sheet.js";
import { localToday, timeWaiting, WAIT_BANDS } from "../lib/planner-wait.js";
import { useIsBelowDesktop } from "../lib/screens.js";
import {
  PLANNER_KINDS,
  PLANNER_KIND_LABEL,
  PLANNER_PRIORITIES,
  PLANNER_PRIORITY_LABEL,
  PLANNER_STATUSES,
  PROJECT_REQUIRED_MESSAGE,
  TITLE_REQUIRED_MESSAGE,
  canWritePlanner,
  commentCellText,
  entryProject,
  formatReportedOn,
  itemStatusLabel,
  itemStatuses,
  plannerTabs,
  selectedTab,
  statusTone,
  type PlannerTab,
} from "../lib/planner.js";
import { WorkCell } from "./PlannerStart.js";
import {
  anyFilter,
  clearHeader,
  isCalendarDate,
  isFiltering,
  type HeaderFilterKey,
  type PlannerFilters,
} from "../lib/planner-filters.js";
import type { PlannerItem, PlannerKind, PlannerListPage, PlannerPriority, PlannerProject, PlannerRow, PlannerStatus } from "../types.js";

/**
 * The Planner grid (epic #252, Task 4; design "Task 4"): one table in the
 * sheet's column order (image 1 on the epic, without Next Steps), area tabs
 * over it and page controls under it. The tab and the page live in the page
 * address (design D2, D8), so a shared address and the back button open the
 * same view.
 *
 * Header filters (Task 5; design "Task 5"): Kind, Reported by, Priority and
 * Status open a list of values to pick, Reported a date range, like the
 * sheet's filter arrows. A search box over the grid matches the Reported issue
 * and Comments columns. Area is the tab row, so no header repeats it. Every
 * filter lives in the page address; the page owns it and this component only
 * reports changes, so each change also returns the grid to page 1.
 *
 * Editing in place (epic #252, Task 6; design "Task 6"): for a member, admin
 * or owner of the row's organisation, the Reported issue cell is a button that
 * becomes a text field (Enter saves, Esc and leaving the field cancel, a blank
 * title is never sent), and Kind, Priority and Status are pickers that save at
 * once. Status goes through the same route as the side panel's status control,
 * so the same rules apply and the same line is written to the log. A saved
 * item is put into the cached pages; a refused save puts the previous value
 * back and shows the API's message in the cell. A viewer gets plain text and
 * the title as a link into the panel. The server checks the same rule, so a
 * hidden control is never the only guard. The No and Comments cells open the
 * side panel at /planner/:id for everyone.
 *
 * Entry rows (epic #252, Task 7; design "Task 7", D9): a writer gets a blank
 * row above the header and one below the last row. A title typed into either
 * and Enter creates an item (Kind Idea; the server sets Medium, New, the
 * reporter, today and the next number) in the open tab's area, "" on All. The
 * new row stays where it was typed, held in this component's state and left
 * out of the fetched rows, until the tab, a filter, the term or the page
 * changes, or the page reloads. Esc and an empty Enter create nothing. A
 * refused create keeps the typed text and shows why. Viewers get neither row;
 * neither is drawn under 1024px (D10).
 *
 * Under 1024px (epic #252, Task 8; design "Task 8", D10) the grid keeps four
 * columns, No, Reported issue, Priority and Status, as plain text, so a 360px
 * screen does not scroll sideways. A tap anywhere on a row opens the side
 * panel, which is where an item is changed on a phone; nothing edits in place.
 * Priority and Status keep their header filters; Kind, Reported by and
 * Reported move behind one Filters button above the grid, in a sheet. Turning
 * the screen across the line redraws the grid, which drops an open cell edit.
 */

/** The grid's columns, in the sheet's order. Work is Compass's own; it sits by the title so it shows without scrolling sideways. */
export const PLANNER_COLUMNS = ["No", "Reported issue", "Work", "Kind", "Reported by", "Reported", "Priority", "Status", "Comments"] as const;

/** The columns under 1024px (spec "Phone grid"). */
export const PHONE_COLUMNS = ["No", "Reported issue", "Priority", "Status"] as const;

/** The header filters whose columns the phone grid hides; the Filters sheet carries them. */
const SHEET_FILTERS: Array<{ key: HeaderFilterKey; column: string }> = [
  { key: "kind", column: "Kind" },
  { key: "by", column: "Reported by" },
  { key: "reported", column: "Reported" },
];

/** The header filter each column carries; No, Reported issue, Work and Comments have none (the search box covers Reported issue and Comments). */
const COLUMN_FILTER: Partial<Record<(typeof PLANNER_COLUMNS)[number], HeaderFilterKey>> = {
  Kind: "kind",
  "Reported by": "by",
  Reported: "reported",
  Priority: "priority",
  Status: "status",
};

/** How long the search box waits after the last key before it changes the address (design "Task 5"). */
export const SEARCH_DEBOUNCE_MS = 300;

/** The placeholder both entry rows show (design "Task 7"). */
export const ENTRY_PLACEHOLDER = "Type a new issue and press Enter";

type Pinned = { listKey: string; top: PlannerRow[]; bottom: PlannerRow[] };

export function PlannerGrid({
  data,
  filters,
  search,
  listKey,
  onArea,
  onPage,
  onFilters,
}: {
  data: PlannerListPage;
  /** The page address, read (Planner.tsx). */
  filters: PlannerFilters;
  /** The address's query string with its "?", kept on links into the panel. */
  search: string;
  /** The list request this page shows; when it changes, rows typed into the entry rows join the sorted list (D9). */
  listKey: string;
  onArea: (tab: PlannerTab) => void;
  onPage: (page: number) => void;
  /** A filter or the term changed; the page writes the address and goes to page 1. */
  onFilters: (change: Partial<Omit<PlannerFilters, "page">>) => void;
}) {
  const tabs = plannerTabs(data.areas);
  const chosen = selectedTab(tabs, filters.area);
  const [open, setOpen] = useState<{ key: HeaderFilterKey; column: string; at: DOMRect | null } | null>(null);
  const filtering = anyFilter(filters);
  const narrow = useIsBelowDesktop();
  const columns: readonly string[] = narrow ? PHONE_COLUMNS : PLANNER_COLUMNS;
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetFiltering = SHEET_FILTERS.some((f) => isFiltering(filters, f.key));
  // A header popover for a column the phone grid hides closes when the screen
  // narrows; the Filters sheet closes when it widens, so it never reopens by itself.
  useEffect(() => {
    if (narrow) setOpen((o) => (o && SHEET_FILTERS.some((f) => f.key === o.key) ? null : o));
    else setSheetOpen(false);
  }, [narrow]);
  const roleOf = (orgId: string) => data.orgs.find((o) => o.id === orgId)?.role;
  // The projects an entry row may add to, and the one it uses without asking.
  const writable = data.projects.filter((p) => p.canWrite);
  const known = entryProject(writable, filters.project);
  const [pickedProject, setPickedProject] = useState("");
  const entryInto = known ?? (writable.some((p) => p.id === pickedProject) ? pickedProject : "");
  // The open tab's area; All is no area (spec "New row takes the open area tab").
  const entryArea = chosen ? (chosen.area ?? "") : (filters.area ?? "");
  const [pinnedState, setPinned] = useState<Pinned>({ listKey, top: [], bottom: [] });
  // Rows typed for another tab, filter or page are no longer pinned (D9).
  const pinned = pinnedState.listKey === listKey ? pinnedState : { listKey, top: [], bottom: [] };
  // Forget them too, so coming back to this tab later shows the sorted list.
  useEffect(() => setPinned((p) => (p.listKey === listKey ? p : { listKey, top: [], bottom: [] })), [listKey]);
  const pinnedIds = new Set([...pinned.top, ...pinned.bottom].map((r) => r.id));
  const fetched = data.rows.filter((r) => !pinnedIds.has(r.id));
  function pin(where: "top" | "bottom", row: PlannerRow) {
    setPinned((p) => {
      const cur = p.listKey === listKey ? p : { listKey, top: [], bottom: [] };
      // The newest typed row sits nearest its entry row.
      return where === "top" ? { ...cur, top: [row, ...cur.top] } : { ...cur, bottom: [...cur.bottom, row] };
    });
  }
  function updatePinned(saved: PlannerItem) {
    const merge = (rows: PlannerRow[]) => rows.map((r) => (r.id === saved.id ? { ...r, ...saved, commentLines: r.commentLines, latestComment: r.latestComment } : r));
    setPinned((p) => ({ ...p, top: merge(p.top), bottom: merge(p.bottom) }));
  }
  // The viewer's date today, read once per render so every row agrees on it (epic #279, design Task 4).
  const today = localToday();
  const rowOf = (row: PlannerRow, pinnedRow: boolean) => (
    <GridRow
      key={row.id}
      row={row}
      search={search}
      today={today}
      writer={canWritePlanner(roleOf(row.orgId))}
      narrow={narrow}
      pinned={pinnedRow}
      onSaved={pinnedRow ? updatePinned : undefined}
    />
  );
  const entry = (where: "top" | "bottom") =>
    writable.length > 0 && !narrow ? (
      <EntryRow
        where={where}
        projectId={entryInto}
        choices={known ? [] : writable}
        onProject={setPickedProject}
        area={entryArea}
        onCreated={(row) => pin(where, row)}
      />
    ) : null;
  const empty = filtering
    ? "No items match these filters."
    : data.total === 0
      ? "No open items here. Closed items are hidden."
      : "Loading…";
  return (
    <>
      <div className="planner-bar">
        {tabs.length > 0 && (
          <div className="planner-tabs scroll-x">
            <SegmentedTabs
              ariaLabel="Areas"
              items={tabs.map((t) => ({ id: t.id, label: `${t.label} · ${t.count}` }))}
              value={chosen?.id ?? ""}
              onChange={(id) => {
                const t = tabs.find((x) => x.id === id);
                if (t) onArea(t);
              }}
            />
          </div>
        )}
        <WaitKey />
        {(narrow || filtering) && (
          <div className="planner-toolbar">
            {narrow && (
              <button
                type="button"
                className={`planner-filters-button${sheetFiltering ? " planner-filter-on" : ""}`}
                aria-haspopup="dialog"
                aria-label={sheetFiltering ? "Filters, filtered" : undefined}
                onClick={() => setSheetOpen(true)}
              >
                Filters
              </button>
            )}
            {filtering && (
              <button
                type="button"
                className="planner-clear-all"
                onClick={() => onFilters({ status: [], kind: [], priority: [], by: [], from: "", to: "", q: "" })}
              >
                Clear all filters
              </button>
            )}
          </div>
        )}
      </div>
      <div className="planner-grid-wrap scroll-x">
        <table className="planner-grid">
          <thead>
            {entry("top")}
            <tr>
              {columns.map((c) => {
                const key = COLUMN_FILTER[c as (typeof PLANNER_COLUMNS)[number]];
                return (
                  <th key={c} scope="col">
                    {key ? (
                      <HeaderButton
                        column={c}
                        active={isFiltering(filters, key)}
                        expanded={open?.key === key}
                        onToggle={(at) => setOpen((o) => (o?.key === key ? null : { key, column: c, at }))}
                      />
                    ) : (
                      c
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {pinned.top.map((row) => rowOf(row, true))}
            {fetched.length === 0 && pinnedIds.size === 0 ? (
              <tr>
                <td colSpan={columns.length} className="planner-empty muted">
                  {empty}
                </td>
              </tr>
            ) : (
              fetched.map((row) => rowOf(row, false))
            )}
            {pinned.bottom.map((row) => rowOf(row, true))}
          </tbody>
          {writable.length > 0 && !narrow && <tfoot>{entry("bottom")}</tfoot>}
        </table>
      </div>
      {open && (
        <FilterPopover
          key={open.key}
          column={open.column}
          at={open.at}
          onClose={() => setOpen(null)}
          onClear={() => onFilters(clearHeader(open.key))}
          active={isFiltering(filters, open.key)}
        >
          {open.key === "reported" ? (
            <DateRange from={filters.from} to={filters.to} onRange={(from, to) => onFilters({ from, to })} />
          ) : (
            <ValueList
              column={open.column}
              options={optionsFor(open.key, data.reporters, filters.by)}
              picked={filters[open.key]}
              onPick={(values) => onFilters({ [open.key]: values } as Partial<PlannerFilters>)}
            />
          )}
        </FilterPopover>
      )}
      {sheetOpen && narrow && (
        <Sheet title="Filters" onClose={() => setSheetOpen(false)}>
          {SHEET_FILTERS.map(({ key, column }) => (
            <section key={key} className="planner-sheet-filter" aria-label={`Filter by ${column}`}>
              <h3>{column}</h3>
              {key === "reported" ? (
                <DateRange from={filters.from} to={filters.to} onRange={(from, to) => onFilters({ from, to })} />
              ) : (
                <ValueList
                  column={column}
                  options={optionsFor(key, data.reporters, filters.by)}
                  picked={filters[key]}
                  onPick={(values) => onFilters({ [key]: values } as Partial<PlannerFilters>)}
                />
              )}
              <button type="button" onClick={() => onFilters(clearHeader(key))} disabled={!isFiltering(filters, key)}>
                Clear {column}
              </button>
            </section>
          ))}
        </Sheet>
      )}
      <Pager
        page={filters.page - 1}
        size={data.pageSize}
        total={data.total}
        label="Planner pages"
        prev="‹ Previous"
        next="Next ›"
        showPages
        onPage={(p) => onPage(p + 1)}
      />
    </>
  );
}

/**
 * The values a header lists. Status in lifecycle order, Closed last; Reported
 * by from the list's `reporters`, plus any name the address picks that this
 * organisation does not use (a shared address from another organisation), so
 * it can still be unticked.
 */
function optionsFor(key: Exclude<HeaderFilterKey, "reported">, reporters: string[], pickedBy: string[]): Array<{ code: string; label: string }> {
  if (key === "status") return PLANNER_STATUSES.map((s) => (s.code === "shaping" ? { ...s, label: "Shaping or investigating" } : s));
  if (key === "kind") return [...PLANNER_KINDS];
  if (key === "priority") return [...PLANNER_PRIORITIES];
  const names = [...reporters, ...pickedBy.filter((n) => !reporters.includes(n))];
  return names.map((n) => ({ code: n, label: n }));
}

/**
 * A header cell's filter button. Its text is the column's name, so the header
 * reads as before; an active filter fills the marker and says so in the name
 * ("Status, filtered").
 */
function HeaderButton({ column, active, expanded, onToggle }: { column: string; active: boolean; expanded: boolean; onToggle: (at: DOMRect | null) => void }) {
  return (
    <button
      type="button"
      className={`planner-filter${active ? " planner-filter-on" : ""}`}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-label={active ? `${column}, filtered` : undefined}
      onClick={(e) => onToggle(e.currentTarget.getBoundingClientRect?.() ?? null)}
    >
      {column}
      <span className="planner-filter-mark" aria-hidden="true" />
    </button>
  );
}

/**
 * The small panel a header button opens. It sits outside the table (fixed,
 * under the button) so the grid's scroll box does not clip it. Esc or a click
 * outside closes it; every pick applies at once.
 */
function FilterPopover({
  column,
  at,
  active,
  onClose,
  onClear,
  children,
}: {
  column: string;
  at: DOMRect | null;
  active: boolean;
  onClose: () => void;
  onClear: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Once, on open: focus the first control and listen for a click outside.
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input")?.focus();
    function outside(e: MouseEvent) {
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      // The header buttons toggle on their own click.
      if (t instanceof Element && t.closest(".planner-filter")) return;
      close.current();
    }
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, []);
  const style = at ? { top: at.bottom + 4, left: Math.max(8, Math.min(at.left, window.innerWidth - 280)) } : undefined;
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`Filter by ${column}`}
      className="planner-popover"
      style={style}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      {children}
      <div className="planner-popover-actions">
        <button type="button" onClick={onClear} disabled={!active}>
          Clear
        </button>
        <button type="button" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}

function ValueList({
  column,
  options,
  picked,
  onPick,
}: {
  column: string;
  options: Array<{ code: string; label: string }>;
  picked: string[];
  onPick: (values: string[]) => void;
}) {
  if (options.length === 0) return <p className="muted">No values yet.</p>;
  return (
    <fieldset className="planner-values">
      <legend className="sr-only">{column}</legend>
      {options.map((o) => (
        <label key={o.code}>
          <input
            type="checkbox"
            checked={picked.includes(o.code)}
            onChange={(e) => onPick(e.target.checked ? [...picked, o.code] : picked.filter((v) => v !== o.code))}
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

/**
 * The Reported header's range: a from date, a to date, or both, each end
 * included. A range whose from is after its to is not applied; the panel says
 * why, and the grid keeps the last good range (design "Failure modes").
 */
function DateRange({ from, to, onRange }: { from: string; to: string; onRange: (from: string, to: string) => void }) {
  const [f, setF] = useState(from);
  const [t, setT] = useState(to);
  useEffect(() => setF(from), [from]);
  useEffect(() => setT(to), [to]);
  const inverted = f !== "" && t !== "" && isCalendarDate(f) && isCalendarDate(t) && f > t;
  function change(nf: string, nt: string) {
    setF(nf);
    setT(nt);
    const ok = (v: string) => v === "" || isCalendarDate(v);
    if (!ok(nf) || !ok(nt)) return;
    if (nf !== "" && nt !== "" && nf > nt) return;
    if (nf !== from || nt !== to) onRange(nf, nt);
  }
  return (
    <div className="planner-range">
      <label>
        From
        <input type="date" value={f} onChange={(e) => change(e.target.value, t)} />
      </label>
      <label>
        To
        <input type="date" value={t} onChange={(e) => change(f, e.target.value)} />
      </label>
      {inverted && (
        <p className="planner-error" role="alert">
          The from date must be on or before the to date.
        </p>
      )}
    </div>
  );
}

/**
 * The search box in the page's top row (design "Task 5"): what is typed reaches the
 * address, and so the list's `q`, 300 ms after the last key. A term changed
 * from outside (Clear all filters, the back button) replaces what is shown.
 */
export function SearchBox({ value, onSearch }: { value: string; onSearch: (q: string) => void }) {
  const [term, setTerm] = useState(value);
  const sent = useRef(value);
  // The newest callback, so a search sent after a tab change keeps that tab.
  const send = useRef(onSearch);
  send.current = onSearch;
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value;
      setTerm(value);
    }
  }, [value]);
  useEffect(() => {
    const next = term.trim();
    if (next === sent.current) return;
    const timer = setTimeout(() => {
      sent.current = next;
      send.current(next);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [term]);
  return (
    <input
      className="planner-search"
      type="search"
      aria-label="Search issues and comments"
      placeholder="Search issues and comments"
      value={term}
      maxLength={200}
      onChange={(e) => setTerm(e.target.value)}
    />
  );
}

/** The API answers in lowercase (`the title is required`); the cell shows a sentence. */
function sentence(msg: string): string {
  const s = msg.charAt(0).toUpperCase() + msg.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

function errorText(e: unknown): string {
  return e instanceof ApiError ? sentence(e.message) : "Something went wrong. Try again.";
}

/**
 * Put a saved item into every cached page of the list (design "Task 6"), keeping
 * the row's comment fields, which an edit does not change, and refresh the item's
 * panel so it shows the new value and, for a status, the new log line.
 */
function storeSaved(qc: QueryClient, saved: PlannerItem) {
  qc.setQueriesData<PlannerListPage>({ queryKey: ["planner"] }, (page) =>
    page ? { ...page, rows: page.rows.map((r) => (r.id === saved.id ? { ...r, ...saved, commentLines: r.commentLines, latestComment: r.latestComment } : r)) } : page,
  );
  void qc.invalidateQueries({ queryKey: ["planner-item", saved.id] });
}

/** What a cell edit sends: a field through PATCH, or a status through the status route. */
type CellChange = { title: string } | { kind: PlannerKind } | { priority: PlannerPriority } | { status: PlannerStatus };

function useCellSave(row: PlannerRow, onSaved?: (item: PlannerItem) => void) {
  const qc = useQueryClient();
  const path = `/api/planner/${encodeURIComponent(row.id)}`;
  return useMutation({
    mutationFn: (change: CellChange) =>
      "status" in change ? api.post<{ item: PlannerItem }>(`${path}/status`, change) : api.patch<{ item: PlannerItem }>(path, change),
    onSuccess: (r) => {
      storeSaved(qc, r.item);
      onSaved?.(r.item);
    },
  });
}

/**
 * A blank entry row (spec "Entry rows at the top and the bottom"). Enter with a
 * title creates the item; Esc and an empty Enter clear the row and send
 * nothing. While the create is in flight the field is read-only, so a second
 * Enter cannot add the item twice. A refused create keeps the text.
 */
function EntryRow({
  where,
  projectId,
  choices,
  onProject,
  area,
  onCreated,
}: {
  where: "top" | "bottom";
  /** The project the item goes to; "" until one is picked. */
  projectId: string;
  /** The projects to pick from; empty when the page already decides it. */
  choices: PlannerProject[];
  onProject: (id: string) => void;
  area: string;
  onCreated: (row: PlannerRow) => void;
}) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [unplaced, setUnplaced] = useState(false);
  const create = useMutation({
    mutationFn: (title: string) => api.post<{ item: PlannerItem }>("/api/planner", { projectIds: [projectId], title, kind: "idea", area }),
    onSuccess: (r) => {
      onCreated({ ...r.item, commentLines: 0, latestComment: null });
      setText("");
      // The tab counts and the total include the new item.
      void qc.invalidateQueries({ queryKey: ["planner"] });
    },
  });
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      create.reset();
      setText("");
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (create.isPending) return;
    const title = text.trim();
    if (title === "") {
      create.reset();
      setText("");
      return;
    }
    if (!projectId) return setUnplaced(true);
    create.mutate(title);
  }
  return (
    <tr className={`planner-entry planner-entry-${where}`}>
      <td className="planner-no" />
      <td className="planner-issue" colSpan={PLANNER_COLUMNS.length - 1}>
        {choices.length > 0 && (
          <select
            className="planner-entry-project"
            aria-label="Project for the new issue"
            value={projectId}
            onChange={(e) => {
              setUnplaced(false);
              onProject(e.target.value);
            }}
          >
            <option value="">Pick a project</option>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <input
          className="planner-cell-input planner-entry-input"
          aria-label={where === "top" ? "New issue at the top" : "New issue at the bottom"}
          placeholder={ENTRY_PLACEHOLDER}
          value={text}
          maxLength={500}
          readOnly={create.isPending}
          onChange={(e) => {
            if (create.isError) create.reset();
            setText(e.target.value);
          }}
          onKeyDown={onKey}
        />
        <CellError message={unplaced && !projectId ? PROJECT_REQUIRED_MESSAGE : create.error ? errorText(create.error) : null} />
      </td>
    </tr>
  );
}

function CellError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="planner-error planner-cell-error" role="alert">
      {message}
    </p>
  );
}

/**
 * The Reported issue cell for a writer (spec "Edit a title in place", "Title is
 * required", "Cancel an edit"). Leaving the field without Enter cancels, so a
 * click elsewhere never saves by surprise.
 */
function TitleCell({ row, onSaved }: { row: PlannerRow; onSaved?: (item: PlannerItem) => void }) {
  const save = useCellSave(row, onSaved);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(row.title);
  const [missing, setMissing] = useState(false);
  // The title shown while its save is in flight; dropped when the save ends.
  const [pending, setPending] = useState<string | null>(null);
  const done = useRef(false);

  function start() {
    done.current = false;
    save.reset();
    setMissing(false);
    setDraft(row.title);
    setEditing(true);
  }
  function stop() {
    done.current = true;
    setEditing(false);
  }
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      stop();
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const title = draft.trim();
    stop();
    if (title === "") return setMissing(true);
    if (title === row.title) return;
    setPending(title);
    save.mutate({ title }, { onSettled: () => setPending(null) });
  }

  return (
    <>
      {editing ? (
        <input
          className="planner-cell-input"
          aria-label="Reported issue"
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          onBlur={() => {
            if (!done.current) stop();
          }}
        />
      ) : (
        <button type="button" className="planner-cell-button" title="Click to edit" onClick={start}>
          {pending ?? row.title}
        </button>
      )}
      <CellError message={missing ? TITLE_REQUIRED_MESSAGE : save.error ? errorText(save.error) : null} />
    </>
  );
}

/**
 * A Kind, Priority or Status cell for a writer: a picker that saves as soon as
 * a value is chosen (spec "Pick a priority in place", "Status in place follows
 * the same rules"). It shows the chosen value while the save is in flight and the
 * row's value otherwise, so a refused save puts the previous value back.
 */
function PickerCell<C extends string>({
  row,
  label,
  value,
  options,
  change,
  onSaved,
  className,
}: {
  row: PlannerRow;
  label: string;
  value: C;
  options: ReadonlyArray<{ code: C; label: string }>;
  change: (code: C) => CellChange;
  onSaved?: (item: PlannerItem) => void;
  /** Added to the select's class: the Status cell's Needs confirmation fill (design D7). */
  className?: string;
}) {
  const save = useCellSave(row, onSaved);
  const [pending, setPending] = useState<C | null>(null);
  return (
    <>
      <select
        className={className ? `planner-cell-select ${className}` : "planner-cell-select"}
        aria-label={label}
        value={pending ?? value}
        disabled={save.isPending}
        onChange={(e) => {
          const code = e.target.value as C;
          if (code === value) return;
          setPending(code);
          save.mutate(change(code), { onSettled: () => setPending(null) });
        }}
      >
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {o.label}
          </option>
        ))}
      </select>
      <CellError message={save.error ? errorText(save.error) : null} />
    </>
  );
}

/**
 * The status dot (epic #279, design Task 3). Hidden from screen readers: the
 * word beside it already says the status, so colour is never the only signal.
 */
/**
 * The key to the waiting line (epic #279, design Task 5, D12/D13): plain words
 * with three swatches, at the right end of the area tabs line, drawn whether or
 * not there are tabs. Each swatch uses its band's `--wait-line` variable, so the
 * key and the rows cannot drift apart. The words carry the meaning, so the
 * swatches are hidden from screen readers.
 */
function WaitKey() {
  return (
    <p className="planner-key">
      <span className="planner-key-title">Not started for</span>
      {WAIT_BANDS.map((b) => (
        <span key={b.band} className={`planner-key-item planner-wait-${b.band}`}>
          <span className="planner-key-swatch" aria-hidden="true" />
          {b.label}
        </span>
      ))}
    </p>
  );
}

function StatusDot({ status }: { status: PlannerStatus }) {
  return <span className={`planner-dot planner-dot-${statusTone(status)}`} aria-hidden="true" />;
}

/** A read-only status: the dot, then the word (viewer's wide cell and every phone cell). */
function StatusText({ row }: { row: PlannerRow }) {
  return (
    <span className={`planner-status planner-status-is-${statusTone(row.status)}`}>
      <StatusDot status={row.status} />
      {itemStatusLabel(row)}
    </span>
  );
}

function GridRow({
  row,
  search,
  today,
  writer,
  narrow = false,
  pinned = false,
  onSaved,
}: {
  row: PlannerRow;
  search: string;
  /** The viewer's date today, YYYY-MM-DD; the time waiting counts to it (design D1, D2). */
  today: string;
  writer: boolean;
  /** Under 1024px: four plain cells, and a tap on the row opens the panel (D10). */
  narrow?: boolean;
  /** A row just typed into an entry row, held where it was typed (D9). */
  pinned?: boolean;
  onSaved?: (item: PlannerItem) => void;
}) {
  const to = `/planner/${row.id}${search}`;
  const navigate = useNavigate();
  const comment = commentCellText(row);
  // A New row that has waited 7 days or more carries its band: the left line
  // in the first cell (D8), and the words under the Reported date (D9).
  const wait = timeWaiting(row, today);
  const rowClass = `planner-status-${row.status}${pinned ? " planner-row-new" : ""}${wait ? ` planner-wait planner-wait-${wait.band}` : ""}`;
  const band = wait ? String(wait.band) : undefined;
  if (narrow) {
    return (
      <tr
        className={`${rowClass} planner-row-tap`}
        data-wait-band={band}
        onClick={(e) => {
          // The title is a link for the keyboard; a tap on it navigates once, through the link.
          if (e.target instanceof Element && e.target.closest("a")) return;
          navigate(to);
        }}
      >
        <td className="planner-no">{row.sheetNumber}</td>
        <td className="planner-issue">
          <Link to={to}>
            {row.title}
            {/* No Reported column on a phone, so the words reach a screen reader here (D11). */}
            {wait && <span className="sr-only">, {wait.text}</span>}
          </Link>
        </td>
        <td className="planner-priority-cell">
          <span className={`planner-priority planner-priority-${row.priority}`}>{PLANNER_PRIORITY_LABEL[row.priority]}</span>
        </td>
        <td className="planner-status-cell">
          <StatusText row={row} />
        </td>
      </tr>
    );
  }
  return (
    <tr className={rowClass} data-wait-band={band}>
      <td className="planner-no">
        {row.sheetNumber ? (
          <Link to={to} aria-label={`Open number ${row.sheetNumber}`}>
            {row.sheetNumber}
          </Link>
        ) : writer ? (
          // A writer's title cell edits, so a row with no number still needs a way into the panel.
          <Link to={to} aria-label={`Open ${row.title}`}>
            ›
          </Link>
        ) : null}
      </td>
      <td className="planner-issue">
        {writer ? (
          <TitleCell row={row} onSaved={onSaved} />
        ) : (
          <Link to={to} title={row.title}>
            {row.title}
          </Link>
        )}
      </td>
      <td>
        <WorkCell item={row} writer={writer} />
      </td>
      <td>
        {writer ? (
          <PickerCell row={row} label="Kind" value={row.kind} options={PLANNER_KINDS} change={(kind) => ({ kind })} onSaved={onSaved} />
        ) : (
          PLANNER_KIND_LABEL[row.kind]
        )}
      </td>
      <td>
        <span className="planner-by" title={row.reportedBy}>
          {row.reportedBy}
        </span>
      </td>
      <td className="planner-date">
        <span className="planner-date-on">{formatReportedOn(row.reportedOn)}</span>
        {/* Always there, empty when there is no wait, so every row has one shape (D9). */}
        <span className="planner-wait-text">{wait?.text ?? ""}</span>
      </td>
      <td>
        {writer ? (
          <PickerCell row={row} label="Priority" value={row.priority} options={PLANNER_PRIORITIES} change={(priority) => ({ priority })} onSaved={onSaved} />
        ) : (
          <span className={`planner-priority planner-priority-${row.priority}`}>{PLANNER_PRIORITY_LABEL[row.priority]}</span>
        )}
      </td>
      <td>
        {writer ? (
          // The dot and the fill follow the saved status, so a refused save shows the old look (D7).
          <span className={`planner-status planner-status-picker planner-status-is-${statusTone(row.status)}`}>
            <StatusDot status={row.status} />
            <PickerCell
              row={row}
              label="Status"
              value={row.status}
              options={itemStatuses(row)}
              change={(status) => ({ status })}
              onSaved={onSaved}
              className={row.status === "needs_confirmation" ? "planner-status-confirm" : undefined}
            />
          </span>
        ) : (
          <StatusText row={row} />
        )}
      </td>
      <td className="planner-comments">
        {comment && (
          <Link to={to} title={comment.text}>
            <span className="planner-comment-text">{comment.text}</span>
            {comment.more > 0 && <span className="planner-comment-more">+{comment.more}</span>}
          </Link>
        )}
      </td>
    </tr>
  );
}
