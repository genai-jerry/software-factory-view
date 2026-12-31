import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Pager } from "../components/Pager.js";
import { SegmentedTabs } from "../components/SegmentedTabs.js";
import {
  PLANNER_KINDS,
  PLANNER_KIND_LABEL,
  PLANNER_PRIORITIES,
  PLANNER_PRIORITY_LABEL,
  PLANNER_STATUSES,
  commentCellText,
  formatReportedOn,
  plannerStatusLabel,
  plannerTabs,
  selectedTab,
  type PlannerTab,
} from "../lib/planner.js";
import {
  anyFilter,
  clearHeader,
  isCalendarDate,
  isFiltering,
  type HeaderFilterKey,
  type PlannerFilters,
} from "../lib/planner-filters.js";
import type { PlannerListPage, PlannerRow } from "../types.js";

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
 * Cells are plain text here: editing in place is the edit-in-place task. The
 * No, Reported issue and Comments cells open the existing side panel at
 * /planner/:id.
 */

/** The grid's columns, in the sheet's order. */
export const PLANNER_COLUMNS = ["No", "Reported issue", "Kind", "Reported by", "Reported", "Priority", "Status", "Comments"] as const;

/** The header filter each column carries; No, Reported issue and Comments have none (the search box covers the last two). */
const COLUMN_FILTER: Partial<Record<(typeof PLANNER_COLUMNS)[number], HeaderFilterKey>> = {
  Kind: "kind",
  "Reported by": "by",
  Reported: "reported",
  Priority: "priority",
  Status: "status",
};

/** How long the search box waits after the last key before it changes the address (design "Task 5"). */
export const SEARCH_DEBOUNCE_MS = 300;

export function PlannerGrid({
  data,
  filters,
  search,
  onArea,
  onPage,
  onFilters,
}: {
  data: PlannerListPage;
  /** The page address, read (Planner.tsx). */
  filters: PlannerFilters;
  /** The address's query string with its "?", kept on links into the panel. */
  search: string;
  onArea: (tab: PlannerTab) => void;
  onPage: (page: number) => void;
  /** A filter or the term changed; the page writes the address and goes to page 1. */
  onFilters: (change: Partial<Omit<PlannerFilters, "page">>) => void;
}) {
  const tabs = plannerTabs(data.areas);
  const chosen = selectedTab(tabs, filters.area);
  const [open, setOpen] = useState<{ key: HeaderFilterKey; column: string; at: DOMRect | null } | null>(null);
  const filtering = anyFilter(filters);
  const empty = filtering
    ? "No items match these filters."
    : data.total === 0
      ? "No open items here. Closed items are hidden."
      : "Loading…";
  return (
    <>
      <div className="planner-toolbar">
        <SearchBox value={filters.q} onSearch={(q) => onFilters({ q })} />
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
      <div className="planner-grid-wrap scroll-x">
        <table className="planner-grid">
          <thead>
            <tr>
              {PLANNER_COLUMNS.map((c) => {
                const key = COLUMN_FILTER[c];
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
            {data.rows.length === 0 ? (
              <tr>
                <td colSpan={PLANNER_COLUMNS.length} className="planner-empty muted">
                  {empty}
                </td>
              </tr>
            ) : (
              data.rows.map((row) => <GridRow key={row.id} row={row} search={search} />)
            )}
          </tbody>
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
  if (key === "status") return [...PLANNER_STATUSES];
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
 * The search box over the grid (design "Task 5"): what is typed reaches the
 * address, and so the list's `q`, 300 ms after the last key. A term changed
 * from outside (Clear all filters, the back button) replaces what is shown.
 */
function SearchBox({ value, onSearch }: { value: string; onSearch: (q: string) => void }) {
  const id = useId();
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
    <div className="planner-search">
      <label htmlFor={id}>Search issues and comments</label>
      <input id={id} type="search" value={term} maxLength={200} onChange={(e) => setTerm(e.target.value)} />
    </div>
  );
}

function GridRow({ row, search }: { row: PlannerRow; search: string }) {
  const to = `/planner/${row.id}${search}`;
  const comment = commentCellText(row);
  return (
    <tr className={`planner-status-${row.status}`}>
      <td className="planner-no">
        {row.sheetNumber ? (
          <Link to={to} aria-label={`Open number ${row.sheetNumber}`}>
            {row.sheetNumber}
          </Link>
        ) : null}
      </td>
      <td className="planner-issue">
        <Link to={to}>{row.title}</Link>
      </td>
      <td>{PLANNER_KIND_LABEL[row.kind]}</td>
      <td>{row.reportedBy}</td>
      <td className="planner-date">{formatReportedOn(row.reportedOn)}</td>
      <td>
        <span className={`planner-priority planner-priority-${row.priority}`}>{PLANNER_PRIORITY_LABEL[row.priority]}</span>
      </td>
      <td>{plannerStatusLabel(row.status)}</td>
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
