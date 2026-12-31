import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../api.js";
import { Pager } from "../components/Pager.js";
import { SegmentedTabs } from "../components/SegmentedTabs.js";
import {
  PLANNER_KINDS,
  PLANNER_KIND_LABEL,
  PLANNER_PRIORITIES,
  PLANNER_PRIORITY_LABEL,
  PLANNER_STATUSES,
  TITLE_REQUIRED_MESSAGE,
  canWritePlanner,
  commentCellText,
  formatReportedOn,
  plannerStatusLabel,
  plannerTabs,
  selectedTab,
  type PlannerTab,
} from "../lib/planner.js";
import type { PlannerItem, PlannerKind, PlannerListPage, PlannerPriority, PlannerRow, PlannerStatus } from "../types.js";

/**
 * The Planner grid (epic #252, Task 4; design "Task 4"): one table in the
 * sheet's column order (image 1 on the epic, without Next Steps), area tabs
 * over it and page controls under it. The tab and the page live in the page
 * address (design D2, D8), so a shared address and the back button open the
 * same view.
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
 */

/** The grid's columns, in the sheet's order. */
export const PLANNER_COLUMNS = ["No", "Reported issue", "Kind", "Reported by", "Reported", "Priority", "Status", "Comments"] as const;

export function PlannerGrid({
  data,
  area,
  page,
  search,
  onArea,
  onPage,
}: {
  data: PlannerListPage;
  /** The address's `area`: null = no tab chosen, "" = No area. */
  area: string | null;
  /** 1-based, as in the address. */
  page: number;
  /** The address's query string with its "?", kept on links into the panel. */
  search: string;
  onArea: (tab: PlannerTab) => void;
  onPage: (page: number) => void;
}) {
  const tabs = plannerTabs(data.areas);
  const chosen = selectedTab(tabs, area);
  return (
    <>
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
      {data.rows.length === 0 ? (
        <p className="muted">{data.total === 0 ? "No open items here. Closed items are hidden." : "Loading…"}</p>
      ) : (
        <div className="planner-grid-wrap scroll-x">
          <table className="planner-grid">
            <thead>
              <tr>
                {PLANNER_COLUMNS.map((c) => (
                  <th key={c} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <GridRow key={row.id} row={row} search={search} writer={canWritePlanner(data.orgs.find((o) => o.id === row.orgId)?.role)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        page={page - 1}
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

function useCellSave(row: PlannerRow) {
  const qc = useQueryClient();
  const path = `/api/planner/${encodeURIComponent(row.id)}`;
  return useMutation({
    mutationFn: (change: CellChange) =>
      "status" in change ? api.post<{ item: PlannerItem }>(`${path}/status`, change) : api.patch<{ item: PlannerItem }>(path, change),
    onSuccess: (r) => storeSaved(qc, r.item),
  });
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
function TitleCell({ row }: { row: PlannerRow }) {
  const save = useCellSave(row);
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
}: {
  row: PlannerRow;
  label: string;
  value: C;
  options: ReadonlyArray<{ code: C; label: string }>;
  change: (code: C) => CellChange;
}) {
  const save = useCellSave(row);
  const [pending, setPending] = useState<C | null>(null);
  return (
    <>
      <select
        className="planner-cell-select"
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

function GridRow({ row, search, writer }: { row: PlannerRow; search: string; writer: boolean }) {
  const to = `/planner/${row.id}${search}`;
  const comment = commentCellText(row);
  return (
    <tr className={`planner-status-${row.status}`}>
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
      <td className="planner-issue">{writer ? <TitleCell row={row} /> : <Link to={to}>{row.title}</Link>}</td>
      <td>
        {writer ? (
          <PickerCell row={row} label="Kind" value={row.kind} options={PLANNER_KINDS} change={(kind) => ({ kind })} />
        ) : (
          PLANNER_KIND_LABEL[row.kind]
        )}
      </td>
      <td>{row.reportedBy}</td>
      <td className="planner-date">{formatReportedOn(row.reportedOn)}</td>
      <td>
        {writer ? (
          <PickerCell row={row} label="Priority" value={row.priority} options={PLANNER_PRIORITIES} change={(priority) => ({ priority })} />
        ) : (
          <span className={`planner-priority planner-priority-${row.priority}`}>{PLANNER_PRIORITY_LABEL[row.priority]}</span>
        )}
      </td>
      <td>
        {writer ? (
          <PickerCell row={row} label="Status" value={row.status} options={PLANNER_STATUSES} change={(status) => ({ status })} />
        ) : (
          plannerStatusLabel(row.status)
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
