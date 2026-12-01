import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api.js";
import { Banner } from "../components/Banner.js";
import { SegmentedTabs } from "../components/SegmentedTabs.js";
import { Sheet } from "../components/Sheet.js";
import {
  PLANNER_KIND_LABEL,
  PLANNER_PRIORITY_LABEL,
  PLANNER_SORTS,
  PLANNER_STATUSES,
  formatReportedOn,
  parseSort,
  parseStatusFilter,
  plannerStatusLabel,
  type PlannerStatusFilter,
} from "../lib/planner.js";
import type { PlannerItem, PlannerItemView, PlannerList } from "../types.js";

/**
 * Planner — the team's ideas, bugs and queries in one list (epic #210, task 4;
 * design "Task 4"). Grouped by project, then area, as the API returns them;
 * sorted by priority, status or reported date; closed items hidden until the
 * status filter asks for them (design D4). Read-only in this task: the add,
 * edit, comment, status and delete controls come with the next page task, so
 * a viewer and a member see the same page here.
 *
 * Sort and filter live in the URL, so opening an item at /planner/:id and
 * closing it again comes back to the same list.
 */
export function PlannerPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = parseStatusFilter(params.get("status"));
  const sort = parseSort(params.get("sort"));
  const search = params.toString() ? `?${params.toString()}` : "";

  const list = useQuery({
    queryKey: ["planner", status, sort],
    queryFn: () => api.get<PlannerList>(`/api/planner?status=${encodeURIComponent(status)}&sort=${encodeURIComponent(sort)}`),
  });

  function setParam(key: "status" | "sort", value: string, fallback: string) {
    const next = new URLSearchParams(params);
    if (value === fallback) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  const groups = list.data?.groups ?? [];
  const empty = list.isSuccess && groups.length === 0;

  return (
    <div className="planner-page">
      <h1>Planner</h1>
      <p className="muted">The team's ideas, bugs and queries, by project and area.</p>

      <div className="planner-controls">
        <label>
          Status
          <select
            aria-label="Status filter"
            value={status}
            onChange={(e) => setParam("status", e.target.value, "open")}
          >
            <option value="open">Open</option>
            {PLANNER_STATUSES.map((s) => (
              <option key={s.code} value={s.code}>
                {s.label}
              </option>
            ))}
            <option value="all">All</option>
          </select>
        </label>
        <SegmentedTabs ariaLabel="Sort by" items={PLANNER_SORTS} value={sort} onChange={(v) => setParam("sort", v, "priority")} />
      </div>

      {list.isError && (
        <Banner tone="error" technical={(list.error as ApiError).message}>
          The planner could not be loaded. Try again in a moment.
        </Banner>
      )}
      {list.isLoading && <p className="muted">Loading…</p>}
      {empty && <p className="muted">{emptyText(status)}</p>}

      {groups.map((g) => (
        <section className="planner-project" key={g.projectId ?? "none"} aria-label={g.projectName ?? "No project"}>
          <h2>{g.projectName ?? "No project"}</h2>
          {g.areas.map((a) => (
            <div className="planner-area" key={a.area}>
              <h3>{a.area || "No area"}</h3>
              <ul className="planner-rows">
                {a.items.map((item) => (
                  <PlannerRow key={item.id} item={item} search={search} />
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}

      {id && <PlannerItemSheet id={id} onClose={() => navigate(`/planner${search}`)} />}
    </div>
  );
}

function emptyText(status: PlannerStatusFilter): string {
  if (status === "open") return "No open items. Choose Closed or All in the status filter to see closed ones.";
  if (status === "all") return "No items yet.";
  return `No items are ${plannerStatusLabel(status)}.`;
}

function PlannerRow({ item, search }: { item: PlannerItem; search: string }) {
  return (
    <li className={`planner-row planner-status-${item.status}`}>
      <Link to={`/planner/${item.id}${search}`}>
        <span className="planner-title">{item.title}</span>
        <span className="planner-meta">
          <span className="chip">{PLANNER_KIND_LABEL[item.kind]}</span>
          <span className={`chip planner-priority-${item.priority}`}>{PLANNER_PRIORITY_LABEL[item.priority]}</span>
          <span className="badge">{plannerStatusLabel(item.status)}</span>
          <span>{item.reportedBy}</span>
          <span>{formatReportedOn(item.reportedOn)}</span>
        </span>
      </Link>
    </li>
  );
}

/** One item over the list. Fields and its log only — no controls in this task. */
function PlannerItemSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const view = useQuery({ queryKey: ["planner-item", id], queryFn: () => api.get<PlannerItemView>(`/api/planner/${encodeURIComponent(id)}`), retry: false });
  const item = view.data?.item;
  const comments = view.data?.comments ?? [];

  return (
    <Sheet title={item?.title ?? "Planner item"} onClose={onClose}>
      {view.isLoading && <p className="muted">Loading…</p>}
      {view.isError && (
        <Banner tone="error" technical={(view.error as ApiError).message}>
          {(view.error as ApiError).status === 404 ? "This item is not in your organisation's planner." : "The item could not be loaded."}
        </Banner>
      )}
      {item && (
        <>
          <dl className="planner-fields">
            <dt>Kind</dt>
            <dd>{PLANNER_KIND_LABEL[item.kind]}</dd>
            <dt>Priority</dt>
            <dd>{PLANNER_PRIORITY_LABEL[item.priority]}</dd>
            <dt>Status</dt>
            <dd>{plannerStatusLabel(item.status)}</dd>
            <dt>Project</dt>
            <dd>{item.projectName ?? "No project"}</dd>
            <dt>Area</dt>
            <dd>{item.area || "No area"}</dd>
            <dt>Reported by</dt>
            <dd>{item.reportedBy}</dd>
            <dt>Reported</dt>
            <dd>{formatReportedOn(item.reportedOn)}</dd>
            {item.sheetNumber && (
              <>
                <dt>Sheet number</dt>
                <dd>{item.sheetNumber}</dd>
              </>
            )}
            {item.conversation && (
              <>
                <dt>Conversation</dt>
                <dd>
                  {item.conversation.title} — started by {item.conversation.startedBy}
                </dd>
              </>
            )}
            {item.issue && (
              <>
                <dt>Issue</dt>
                <dd>
                  <a href={item.issue.url} target="_blank" rel="noreferrer">
                    {item.issue.repo}#{item.issue.number}
                  </a>
                </dd>
              </>
            )}
          </dl>
          <h3>Log</h3>
          {comments.length === 0 ? (
            <p className="muted">No comments yet.</p>
          ) : (
            <ol className="planner-log">
              {comments.map((c) => (
                <li key={c.id} className={c.entry}>
                  <span className="muted">
                    {c.author} · {formatReportedOn(c.createdAt.slice(0, 10))}
                  </span>
                  {"\n"}
                  {c.body}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </Sheet>
  );
}
