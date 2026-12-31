import { Link } from "react-router-dom";
import { Pager } from "../components/Pager.js";
import { SegmentedTabs } from "../components/SegmentedTabs.js";
import {
  PLANNER_KIND_LABEL,
  PLANNER_PRIORITY_LABEL,
  commentCellText,
  formatReportedOn,
  plannerStatusLabel,
  plannerTabs,
  selectedTab,
  type PlannerTab,
} from "../lib/planner.js";
import type { PlannerListPage, PlannerRow } from "../types.js";

/**
 * The Planner grid (epic #252, Task 4; design "Task 4"): one table in the
 * sheet's column order (image 1 on the epic, without Next Steps), area tabs
 * over it and page controls under it. The tab and the page live in the page
 * address (design D2, D8), so a shared address and the back button open the
 * same view.
 *
 * Cells are plain text here: editing in place is the edit-in-place task, the
 * header filters are the header filters task. The No, Reported issue and
 * Comments cells open the existing side panel at /planner/:id.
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
                <GridRow key={row.id} row={row} search={search} />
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
