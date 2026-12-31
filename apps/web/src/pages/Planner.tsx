import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api.js";
import { Banner } from "../components/Banner.js";
import { SegmentedTabs } from "../components/SegmentedTabs.js";
import { Sheet } from "../components/Sheet.js";
import { isOrgAdminRole } from "../lib/labels.js";
import {
  PLANNER_KINDS,
  PLANNER_KIND_LABEL,
  PLANNER_PRIORITIES,
  PLANNER_PRIORITY_LABEL,
  PLANNER_SORTS,
  PLANNER_STATUSES,
  TITLE_REQUIRED_MESSAGE,
  canWritePlanner,
  formatReportedOn,
  groupPlannerRows,
  parseSort,
  plannerListPath,
  parseStatusFilter,
  plannerStatusLabel,
  type PlannerStatusFilter,
} from "../lib/planner.js";
import type { PlannerComment, PlannerItem, PlannerItemView, PlannerKind, PlannerListPage, PlannerPriority, PlannerStatus } from "../types.js";
import { NEW_PRODUCT, targetOptions, type Target as ShapeTarget } from "./Shape.js";

/**
 * Planner — the team's ideas, bugs and queries in one list (epic #210, task 4;
 * design "Task 4"). Grouped by project, then area, as the API returns them;
 * sorted by priority, status or reported date; closed items hidden until the
 * status filter asks for them (design D4).
 *
 * Writing controls (task 5, design "Task 5"): members, admins and owners get
 * an add form, editable fields, the comment box and the status control;
 * admins and owners also get Delete (design D3). A viewer sees none of them.
 * The server checks the same rule, so a hidden control is never the only
 * guard. Every write invalidates ["planner"] and the open item.
 *
 * Import (task 10, design "Task 10"): admins and owners get "Import from
 * sheet", which sends one tab's CSV to the import route and shows its report.
 * Members and viewers never see it; the server refuses them anyway (D3).
 *
 * Shape this / Investigate this (task 8, design "Task 8"): a writer starts a
 * conversation from the item in a repository they pick, the item's project
 * offered first. The item shows who started its conversation; only that
 * person gets a link to open it (the conversation stays private).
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

  // The API answers one page of flat rows (epic #252, Task 1); the page keeps
  // its grouped look by grouping and sorting that page here until the grid
  // replaces it. The sort no longer goes to the API.
  const list = useQuery({
    queryKey: ["planner", status],
    queryFn: () => api.get<PlannerListPage>(plannerListPath(status)),
  });

  function setParam(key: "status" | "sort", value: string, fallback: string) {
    const next = new URLSearchParams(params);
    if (value === fallback) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  const groups = list.data ? groupPlannerRows(list.data.rows, sort) : [];
  const empty = list.isSuccess && groups.length === 0;
  // The organisation a new item goes to when no project is chosen: the first
  // one where this person may write. With a project, the API uses its organisation.
  const writableOrg = list.data?.orgs.find((o) => canWritePlanner(o.role))?.id ?? null;
  const areas = [...new Set(groups.flatMap((g) => g.areas.map((a) => a.area)).filter((a) => a !== ""))].sort();
  // The organisation an import without a project goes to: the first one this
  // person administers. With a project, the API uses the project's organisation.
  const adminOrg = list.data?.orgs.find((o) => isOrgAdminRole(o.role))?.id ?? null;
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);

  return (
    <div className="planner-page">
      <h1>Planner</h1>
      <p className="muted">The team's ideas, bugs and queries, by project and area.</p>
      {writableOrg && (
        <button type="button" className="primary" onClick={() => setAdding(true)}>
          Add item
        </button>
      )}
      {adminOrg && (
        <button type="button" onClick={() => setImporting(true)}>
          Import from sheet
        </button>
      )}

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

      {id && <PlannerItemSheet id={id} areas={areas} onClose={() => navigate(`/planner${search}`)} />}
      {adding && writableOrg && <AddItemSheet orgId={writableOrg} areas={areas} onClose={() => setAdding(false)} />}
      {importing && adminOrg && <ImportSheet orgId={adminOrg} onClose={() => setImporting(false)} />}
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

interface Target {
  projectId: string | null;
  projectName: string | null;
}

/** The organisation's projects, from the same list Add work and Shape use (design "Task 5"). */
function useProjects(): Array<{ id: string; name: string }> {
  const targets = useQuery({ queryKey: ["work-targets"], queryFn: () => api.get<{ targets: Target[] }>("/api/work/targets") });
  const seen = new Map<string, string>();
  for (const t of targets.data?.targets ?? []) if (t.projectId && t.projectName) seen.set(t.projectId, t.projectName);
  return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The fields an add or an edit sends. */
interface ItemFields {
  title: string;
  kind: PlannerKind;
  priority: PlannerPriority;
  projectId: string;
  area: string;
}

/**
 * Title, kind, priority, project and area — the add form and the edit form
 * share it. An empty title shows the message without calling the API
 * (spec "Title is required"); an API refusal shows the API's own message.
 */
function ItemForm({
  initial,
  areas,
  submitLabel,
  busy,
  error,
  onSubmit,
}: {
  initial: ItemFields;
  areas: string[];
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (fields: ItemFields) => void;
}) {
  const [f, setF] = useState<ItemFields>(initial);
  const [titleMissing, setTitleMissing] = useState(false);
  const projects = useProjects();
  const areaList = useId();
  const set = <K extends keyof ItemFields>(k: K, v: ItemFields[K]) => setF((prev) => ({ ...prev, [k]: v }));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (f.title.trim() === "") {
      setTitleMissing(true);
      return;
    }
    setTitleMissing(false);
    onSubmit({ ...f, title: f.title.trim(), area: f.area.trim() });
  }

  return (
    <form className="planner-form" onSubmit={submit} noValidate>
      <label>
        Title
        <input value={f.title} onChange={(e) => set("title", e.target.value)} aria-invalid={titleMissing || undefined} />
      </label>
      {titleMissing && (
        <p className="planner-error" role="alert">
          {TITLE_REQUIRED_MESSAGE}
        </p>
      )}
      <label>
        Kind
        <select value={f.kind} onChange={(e) => set("kind", e.target.value as PlannerKind)}>
          {PLANNER_KINDS.map((k) => (
            <option key={k.code} value={k.code}>
              {k.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Priority
        <select value={f.priority} onChange={(e) => set("priority", e.target.value as PlannerPriority)}>
          {PLANNER_PRIORITIES.map((p) => (
            <option key={p.code} value={p.code}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Project
        <select value={f.projectId} onChange={(e) => set("projectId", e.target.value)}>
          <option value="">No project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Area
        <input value={f.area} list={areaList} placeholder="Optional, e.g. Main" onChange={(e) => set("area", e.target.value)} />
        <datalist id={areaList}>
          {areas.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
      </label>
      {error && (
        <p className="planner-error" role="alert">
          {sentence(error)}
        </p>
      )}
      <button type="submit" className="primary" disabled={busy}>
        {busy ? "Saving…" : submitLabel}
      </button>
    </form>
  );
}

/** The API answers in lowercase (`the title is required`); the page shows a sentence. */
function sentence(msg: string): string {
  const s = msg.charAt(0).toUpperCase() + msg.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

function errorText(e: unknown): string | null {
  if (!e) return null;
  return e instanceof ApiError ? e.message : "Something went wrong. Try again.";
}

/** "Add item": a new item starts at New, reported by the person, today (the API sets those). */
function AddItemSheet({ orgId, areas, onClose }: { orgId: string; areas: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: (f: ItemFields) =>
      api.post<{ item: PlannerItem }>("/api/planner", {
        title: f.title,
        kind: f.kind,
        priority: f.priority,
        area: f.area,
        // With a project the API takes its organisation; without one, this person's.
        ...(f.projectId ? { projectId: f.projectId } : { orgId }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["planner"] });
      onClose();
    },
  });
  return (
    <Sheet title="Add item" onClose={onClose}>
      <ItemForm
        initial={{ title: "", kind: "idea", priority: "medium", projectId: "", area: "" }}
        areas={areas}
        submitLabel="Add item"
        busy={add.isPending}
        error={errorText(add.error)}
        onSubmit={(f) => add.mutate(f)}
      />
    </Sheet>
  );
}

/** One item over the list: its fields, the controls the person's role allows, and its log. */
function PlannerItemSheet({ id, areas, onClose }: { id: string; areas: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  const path = `/api/planner/${encodeURIComponent(id)}`;
  const view = useQuery({ queryKey: ["planner-item", id], queryFn: () => api.get<PlannerItemView>(path), retry: false });
  const item = view.data?.item;
  const comments = view.data?.comments ?? [];
  const role = view.data?.role ?? null;
  const writer = canWritePlanner(role);
  const admin = isOrgAdminRole(role ?? undefined);
  const [editing, setEditing] = useState(false);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["planner"] });
    void qc.invalidateQueries({ queryKey: ["planner-item", id] });
  };
  const edit = useMutation({
    mutationFn: (f: ItemFields) =>
      api.patch<{ item: PlannerItem }>(path, {
        title: f.title,
        kind: f.kind,
        priority: f.priority,
        area: f.area,
        projectId: f.projectId === "" ? null : f.projectId,
      }),
    onSuccess: () => {
      setEditing(false);
      refresh();
    },
  });
  const status = useMutation({
    mutationFn: (s: PlannerStatus) => api.post<{ item: PlannerItem }>(`${path}/status`, { status: s }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api.del<{ ok: true }>(path),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["planner"] });
      qc.removeQueries({ queryKey: ["planner-item", id] });
      onClose();
    },
  });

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
          {editing ? (
            <ItemForm
              initial={{ title: item.title, kind: item.kind, priority: item.priority, projectId: item.projectId ?? "", area: item.area }}
              areas={areas}
              submitLabel="Save"
              busy={edit.isPending}
              error={errorText(edit.error)}
              onSubmit={(f) => edit.mutate(f)}
            />
          ) : (
            <ItemDetails item={item} />
          )}
          {writer && (
            <div className="planner-actions">
              {editing ? (
                <button
                  type="button"
                  onClick={() => {
                    edit.reset();
                    setEditing(false);
                  }}
                >
                  Cancel edit
                </button>
              ) : (
                <button type="button" onClick={() => setEditing(true)}>
                  Edit
                </button>
              )}
              <label>
                Status
                <select
                  aria-label="Item status"
                  value={item.status}
                  disabled={status.isPending}
                  onChange={(e) => status.mutate(e.target.value as PlannerStatus)}
                >
                  {PLANNER_STATUSES.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {status.error && (
            <p className="planner-error" role="alert">
              {sentence(errorText(status.error) ?? "")}
            </p>
          )}
          <h3>Log</h3>
          {writer && <StartConversation item={item} />}
          <PlannerLog comments={comments} />
          {writer && <CommentBox path={path} onAdded={refresh} />}
          {admin && <DeleteControl busy={remove.isPending} error={errorText(remove.error)} onDelete={() => remove.mutate()} />}
        </>
      )}
    </Sheet>
  );
}

function ItemDetails({ item }: { item: PlannerItem }) {
  return (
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
            {/* Conversations are open to the whole team. */}
            <Link to={`${item.conversation.kind === "investigate" ? "/investigate" : "/shape"}/${item.conversation.id}`}>{item.conversation.title}</Link>
            {" — "}Conversation started by {item.conversation.startedBy}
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
  );
}

/**
 * The choices for where a conversation from an item runs: the Shape page's
 * own list (design "Task 8"), without "something new", with the item's
 * project — "All of <project>" and its repositories — moved to the front.
 */
export function plannerTargetOptions(enabled: ShapeTarget[], projectId: string | null): Array<{ value: string; label: string }> {
  const options = targetOptions(enabled).filter((o) => o.value !== NEW_PRODUCT);
  if (!projectId) return options;
  const inProject = new Set([`project:${projectId}`, ...enabled.filter((t) => t.projectId === projectId).map((t) => t.id)]);
  return [...options.filter((o) => inProject.has(o.value)), ...options.filter((o) => !inProject.has(o.value))];
}

/** What a 409 from POST /api/shape carries: who holds the item's conversation. */
interface LinkHolder {
  linkedBy: string;
  conversationTitle: string;
}

function linkHolderOf(e: unknown): LinkHolder | null {
  if (!(e instanceof ApiError) || e.status !== 409) return null;
  const body = (e.body ?? {}) as Partial<LinkHolder>;
  return { linkedBy: body.linkedBy || "Someone", conversationTitle: body.conversationTitle ?? "" };
}

/**
 * "Shape this" on an idea or a query, "Investigate this" on a bug. Pressing it
 * asks for the repository; the API picks the lane from the item's kind. When
 * someone already started a conversation on the item, the API answers 409 and
 * the person confirms before a new one takes the link (design D7).
 */
function StartConversation({ item }: { item: PlannerItem }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const investigate = item.kind === "bug";
  const label = investigate ? "Investigate this" : "Shape this";
  const [picking, setPicking] = useState(false);
  const [choice, setChoice] = useState("");
  const targets = useQuery({
    queryKey: ["work-targets"],
    queryFn: () => api.get<{ targets: ShapeTarget[] }>("/api/work/targets"),
    enabled: picking,
  });
  const enabled = (targets.data?.targets ?? []).filter((t) => t.factoryEnabled);
  const options = plannerTargetOptions(enabled, item.projectId);
  const chosen = choice || options[0]?.value || "";
  const pickId = useId();

  const start = useMutation({
    mutationFn: (replace: boolean) =>
      api.post<{ id: string }>("/api/shape", {
        plannerItemId: item.id,
        ...(chosen.startsWith("project:") ? { projectId: chosen.slice("project:".length) } : { repoId: chosen }),
        ...(replace ? { replace: true } : {}),
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["planner"] });
      void qc.invalidateQueries({ queryKey: ["planner-item", item.id] });
      void qc.invalidateQueries({ queryKey: ["shape"] });
      navigate(`${investigate ? "/investigate" : "/shape"}/${r.id}`);
    },
  });
  const holder = linkHolderOf(start.error);

  if (!picking) {
    return (
      <div className="planner-start">
        <button type="button" className="primary" onClick={() => setPicking(true)}>
          {label}
        </button>
      </div>
    );
  }
  return (
    <div className="planner-start">
      <label htmlFor={pickId}>{investigate ? "Where did it happen" : "Which product"}</label>
      {targets.isLoading ? (
        <p className="muted">Reading the projects…</p>
      ) : options.length === 0 ? (
        <p className="muted">No repository is set up for the factory yet.</p>
      ) : (
        <select id={pickId} value={chosen} onChange={(e) => setChoice(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {holder ? (
        <div className="planner-replace" role="alert">
          <p>
            {holder.linkedBy} already started a conversation on this item{holder.conversationTitle ? `: ${holder.conversationTitle}` : ""}.
          </p>
          <button type="button" className="primary" disabled={start.isPending} onClick={() => start.mutate(true)}>
            Start a new one
          </button>
          <button
            type="button"
            onClick={() => {
              start.reset();
              setPicking(false);
            }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <>
          <button type="button" className="primary" disabled={!chosen || start.isPending} onClick={() => start.mutate(false)}>
            {start.isPending ? "Opening…" : label}
          </button>
          <button type="button" onClick={() => setPicking(false)}>
            Cancel
          </button>
          {start.error && (
            <p className="planner-error" role="alert">
              {sentence(errorText(start.error) ?? "")}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** The log, oldest first as the API sends it; status changes in a muted style (design "Task 5"). */
function PlannerLog({ comments }: { comments: PlannerComment[] }) {
  if (comments.length === 0) return <p className="muted">No comments yet.</p>;
  return (
    <ol className="planner-log">
      {comments.map((c) => (
        <li key={c.id} className={c.entry}>
          <span className="muted">
            {c.author} · {formatReportedOn(c.createdAt.slice(0, 10))}
          </span>
          {"\n"}
          {c.entry === "status" ? <span className="muted">{c.body}</span> : c.body}
        </li>
      ))}
    </ol>
  );
}

/** The comment box. Send stays disabled while the box is empty or only spaces (spec "Empty comment"). */
function CommentBox({ path, onAdded }: { path: string; onAdded: () => void }) {
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: (body: string) => api.post<{ comment: PlannerComment }>(`${path}/comments`, { body }),
    onSuccess: () => {
      setText("");
      onAdded();
    },
  });
  const empty = text.trim() === "";
  return (
    <form
      className="planner-comment"
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty) add.mutate(text.trim());
      }}
    >
      <label>
        Comment
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {add.error && (
        <p className="planner-error" role="alert">
          {sentence(errorText(add.error) ?? "")}
        </p>
      )}
      <button type="submit" disabled={empty || add.isPending}>
        {add.isPending ? "Sending…" : "Add comment"}
      </button>
    </form>
  );
}

/** Delete, for admins and owners only (design D3), behind one confirm step. */
function DeleteControl({ busy, error, onDelete }: { busy: boolean; error: string | null; onDelete: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="planner-delete">
      {asking ? (
        <>
          <p>Delete this item and its comments? A linked conversation or issue stays as it is.</p>
          <button type="button" className="danger" disabled={busy} onClick={onDelete}>
            {busy ? "Deleting…" : "Yes, delete"}
          </button>
          <button type="button" onClick={() => setAsking(false)}>
            Keep it
          </button>
        </>
      ) : (
        <button type="button" className="danger" onClick={() => setAsking(true)}>
          Delete item
        </button>
      )}
      {error && (
        <p className="planner-error" role="alert">
          {sentence(error)}
        </p>
      )}
    </div>
  );
}

/** The import route's report (design "API", `POST /api/planner/import`). */
interface ImportReport {
  added: number;
  skipped: Array<{ row: number; reason: string }>;
  notes: Array<{ row: number; note: string }>;
  /** Whole-file lines such as `3 rows with status "Done" were read as Closed` (epic 252, design D11). */
  summary?: string[];
}

/** The import route refuses a larger body (design D10); the browser says so before uploading. */
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * "Import from sheet" (design "Task 10"): one tab's CSV, the project, the area
 * (the tab's name) and the kind for rows without one. After the import the
 * sheet shows the report — added, skipped with reasons, rows read differently —
 * and the list refreshes. A refusal (such as the missing "Reported Issue"
 * column) shows the API's own message.
 */
function ImportSheet({ orgId, onClose }: { orgId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const projects = useProjects();
  const [file, setFile] = useState<File | null>(null);
  const [projectId, setProjectId] = useState("");
  const [area, setArea] = useState("");
  const [kind, setKind] = useState<PlannerKind>("idea");
  const [problem, setProblem] = useState<string | null>(null);

  const run = useMutation({
    mutationFn: async () => {
      const csv = await file!.text();
      return api.post<ImportReport>("/api/planner/import", {
        csv,
        area: area.trim(),
        kind,
        // With a project the API takes its organisation; without one, the one this person administers.
        ...(projectId ? { projectId } : { orgId }),
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["planner"] });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return setProblem("Choose the CSV file first.");
    if (file.size > IMPORT_MAX_BYTES) return setProblem("The file is larger than 2 MB. Export one tab at a time.");
    if (area.trim() === "") return setProblem("The area is required. Use the sheet tab's name.");
    setProblem(null);
    run.mutate();
  }

  const report = run.data;
  return (
    <Sheet title="Import from sheet" onClose={onClose}>
      {report ? (
        <ImportResult report={report} onClose={onClose} />
      ) : (
        <form className="planner-form" onSubmit={submit} noValidate>
          <p className="muted">Export one tab as CSV: File → Download → Comma-separated values.</p>
          <label>
            CSV file
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setProblem(null);
              }}
            />
          </label>
          <label>
            Project
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">No project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Area
            <input value={area} placeholder="the sheet tab's name, e.g. Main" onChange={(e) => setArea(e.target.value)} />
          </label>
          <label>
            Kind for rows without one
            <select value={kind} onChange={(e) => setKind(e.target.value as PlannerKind)}>
              {PLANNER_KINDS.map((k) => (
                <option key={k.code} value={k.code}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          {(problem ?? run.error) && (
            <p className="planner-error" role="alert">
              {problem ?? sentence(errorText(run.error) ?? "")}
            </p>
          )}
          <button type="submit" className="primary" disabled={run.isPending}>
            {run.isPending ? "Importing…" : "Import"}
          </button>
        </form>
      )}
    </Sheet>
  );
}

function ImportResult({ report, onClose }: { report: ImportReport; onClose: () => void }) {
  return (
    <div className="planner-import-report" role="status">
      <p>
        <strong>
          Added {report.added} {report.added === 1 ? "item" : "items"}.
        </strong>
      </p>
      {report.skipped.length > 0 && (
        <>
          <h3>Rows skipped</h3>
          <ul aria-label="Rows skipped">
            {report.skipped.map((s) => (
              <li key={`s${s.row}`}>
                Row {s.row}: {s.reason}
              </li>
            ))}
          </ul>
        </>
      )}
      {(report.summary ?? []).length > 0 && (
        <ul aria-label="Import summary">
          {(report.summary ?? []).map((line, i) => (
            <li key={`sum${i}`}>{line}</li>
          ))}
        </ul>
      )}
      {report.notes.length > 0 && (
        <>
          <h3>Rows read differently</h3>
          <ul aria-label="Rows read differently">
            {report.notes.map((n, i) => (
              <li key={`n${n.row}-${i}`}>
                Row {n.row}: {n.note}
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" onClick={onClose}>
        Done
      </button>
    </div>
  );
}
