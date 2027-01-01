import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api.js";
import { Banner } from "../components/Banner.js";
import { Sheet } from "../components/Sheet.js";
import { isOrgAdminRole } from "../lib/labels.js";
import { localToday, timeWaiting } from "../lib/planner-wait.js";
import { useIsBelowDesktop } from "../lib/screens.js";
import {
  PLANNER_KINDS,
  PLANNER_KIND_LABEL,
  PLANNER_PRIORITIES,
  PLANNER_PRIORITY_LABEL,
  PROJECT_REQUIRED_MESSAGE,
  TITLE_REQUIRED_MESSAGE,
  canWritePlanner,
  conversationPath,
  entryProject,
  formatReportedOn,
  itemStatusLabel,
  itemStatuses,
  type PlannerTab,
} from "../lib/planner.js";
import { NO_PROJECT, plannerListPath, readFilters, withFilter, writeFilters, type PlannerFilters } from "../lib/planner-filters.js";
import type { PlannerComment, PlannerItem, PlannerItemView, PlannerKind, PlannerListPage, PlannerPriority, PlannerProject, PlannerStatus } from "../types.js";
import { PlannerGrid, SearchBox } from "./PlannerGrid.js";
import { StartConversation } from "./PlannerStart.js";

/**
 * Planner — the team's ideas, bugs and queries as one grid in the sheet's
 * column order (epic #252, Task 4; design "Task 4"), with a tab per area and
 * 50 rows a page, newest reported first. The grid itself is PlannerGrid.tsx.
 * The tab and the page live in the page address (design D2, D8), so opening
 * an item at /planner/:id and closing it again comes back to the same view.
 * Every header filter and the search term live in the address too (Task 5),
 * so a shared address opens the same view; Closed stays hidden until the
 * Status filter picks it.
 *
 * The side panel (epic #210, tasks 5 and 8): members, admins and owners get
 * the edit form (with project and area, which the grid has no column for),
 * the comment box, the status control and Shape this / Investigate this;
 * admins and owners also get Delete (design D3). A viewer sees the same grid
 * and the panel without any of them. The server checks the same rule, so a
 * hidden control is never the only guard. Every write invalidates ["planner"]
 * and the open item, so a new comment shows in the Comments cell and a moved
 * item leaves its tab.
 *
 * Projects: every item is in one or more, and a person sees the items of the
 * projects they were added to in Settings. Owners and admins see all of them,
 * and the items in no project, which they place from "No project". The server
 * decides; the page only offers what it was sent.
 *
 * Import (epic #210, task 10): admins and owners get "Import from sheet"
 * under the "⋯" menu, since it is mostly used once. It sends one tab's CSV to the import route and shows its report.
 * Members and viewers never see it; the server refuses them anyway (D3).
 */
export function PlannerPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const { area, page } = filters;
  const search = params.toString() ? `?${params.toString()}` : "";
  // The request carries exactly the address's filters (design "Task 5").
  const path = plannerListPath(filters);

  const list = useQuery({
    queryKey: ["planner", path],
    queryFn: () => api.get<PlannerListPage>(path),
    placeholderData: keepPreviousData,
  });

  function show(next: PlannerFilters) {
    setParams(writeFilters(next));
  }

  // A filter, the term or a new tab starts at page 1 (design D8).
  function changeFilters(change: Partial<Omit<PlannerFilters, "page">>) {
    show(withFilter(filters, change));
  }

  function chooseArea(tab: PlannerTab) {
    changeFilters({ area: tab.area });
  }

  function choosePage(p: number) {
    show({ ...filters, page: Math.max(1, p) });
  }

  // A page past the last one (after a delete, or a stale address) answers no
  // rows with the real total; step back to the last page (design "Failure modes").
  const data = list.data;
  const lastPage = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const pastEnd = !!data && !list.isPlaceholderData && data.rows.length === 0 && data.total > 0 && page > lastPage;
  useEffect(() => {
    if (pastEnd) choosePage(lastPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pastEnd, lastPage]);

  const areas = (data?.areas ?? []).map((a) => a.area).filter((a) => a !== "");
  const projects = data?.projects ?? [];
  const adminOrgs = (data?.orgs ?? []).filter((o) => isOrgAdminRole(o.role)).map((o) => o.id);
  const adminProjects = projects.filter((p) => adminOrgs.includes(p.orgId));
  const writable = projects.filter((p) => p.canWrite);
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const narrow = useIsBelowDesktop();
  // A shared address may name a project this person is not in, or one since deleted.
  const noAccess = list.isError && (list.error as ApiError).status === 404;

  const showGrid = !!data && !noAccess && (projects.length > 0 || adminOrgs.length > 0);

  return (
    <div className="planner-page">
      {/* One row, so the issues start near the top: title, project, search, actions. */}
      <div className="planner-head">
        <h1>Planner</h1>
        {data && (projects.length > 1 || adminOrgs.length > 0) && (
          <select
            className="planner-project-pick"
            aria-label="Project"
            value={filters.project ?? ""}
            onChange={(e) => changeFilters({ project: e.target.value || null, area: null })}
          >
            <option value="">{adminOrgs.length > 0 ? "All projects" : "All my projects"}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            {adminOrgs.length > 0 && <option value={NO_PROJECT}>No project ({data.noProject ?? 0})</option>}
          </select>
        )}
        {showGrid && <SearchBox value={filters.q} onSearch={(q) => changeFilters({ q })} />}
        {narrow && writable.length > 0 && (
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            Add issue
          </button>
        )}
        {adminProjects.length > 0 && <MoreActions onImport={() => setImporting(true)} />}
      </div>

      {noAccess ? (
        <div className="planner-no-access" role="alert">
          <p>You are not in this project, or it no longer exists.</p>
          <button type="button" onClick={() => show({ ...filters, project: null, page: 1 })}>
            Show my projects
          </button>
        </div>
      ) : (
        list.isError && (
          <Banner tone="error" technical={(list.error as ApiError).message}>
            The planner could not be loaded. Try again in a moment.
          </Banner>
        )
      )}
      {list.isLoading && <p className="muted">Loading…</p>}
      {data && !noAccess && adminOrgs.length > 0 && filters.project === NO_PROJECT && !list.isPlaceholderData && (
        <AssignBar total={data.total} filters={filters} projects={adminProjects} />
      )}
      {data && !noAccess && projects.length === 0 && (
        <p>
          {adminOrgs.length > 0
            ? "There are no projects yet. Add one in Settings, then add issues to it."
            : "You are not in any project yet. Ask an owner or admin to add you in Settings, under the project's people."}
        </p>
      )}
      {data && showGrid && (
        <PlannerGrid data={data} filters={filters} search={search} listKey={path} onArea={chooseArea} onPage={choosePage} onFilters={changeFilters} />
      )}

      {id && <PlannerItemSheet id={id} areas={areas} projects={writable} onClose={() => navigate(`/planner${search}`)} />}
      {importing && <ImportSheet projects={adminProjects} onClose={() => setImporting(false)} />}
      {adding && (
        <AddSheet
          projects={writable}
          initialProject={entryProject(writable, filters.project)}
          area={area ?? ""}
          areas={areas}
          onAdded={() => setAdding(false)}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}

/** What admins rarely need, kept off the row: a "⋯" menu that closes on a choice, a click outside or Escape. */
function MoreActions({ onImport }: { onImport: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      toggle.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div className="planner-more" ref={box}>
      <button ref={toggle} type="button" aria-label="More actions" title="More actions" aria-expanded={open} onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && (
        <div className="planner-more-list">
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onImport();
            }}
          >
            Import from sheet
          </button>
        </div>
      )}
    </div>
  );
}

/** The fields an edit sends. */
interface ItemFields {
  title: string;
  kind: PlannerKind;
  priority: PlannerPriority;
  projectIds: string[];
  area: string;
}

/**
 * Title, kind, priority, projects and area — the side panel's edit form, and a
 * phone's Add issue. The grid has no project or area column, so this is where
 * both change. An empty title or no project shows the message without calling
 * the API (spec "Title is required"); an API refusal shows the API's own message.
 */
function ItemForm({
  initial,
  projects,
  areas,
  submitLabel,
  busy,
  error,
  onSubmit,
}: {
  initial: ItemFields;
  /** The projects this person may put the item in. */
  projects: PlannerProject[];
  areas: string[];
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (fields: ItemFields) => void;
}) {
  const [f, setF] = useState<ItemFields>(initial);
  const [titleMissing, setTitleMissing] = useState(false);
  const [projectMissing, setProjectMissing] = useState(false);
  const areaList = useId();
  const set = <K extends keyof ItemFields>(k: K, v: ItemFields[K]) => setF((prev) => ({ ...prev, [k]: v }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const noTitle = f.title.trim() === "";
    const noProject = f.projectIds.length === 0;
    setTitleMissing(noTitle);
    setProjectMissing(noProject);
    if (noTitle || noProject) return;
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
      <ProjectChecks projects={projects} picked={f.projectIds} onPick={(ids) => set("projectIds", ids)} />
      {projectMissing && (
        <p className="planner-error" role="alert">
          {PROJECT_REQUIRED_MESSAGE}
        </p>
      )}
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

/** One or more projects, as boxes to tick. */
function ProjectChecks({ projects, picked, onPick }: { projects: PlannerProject[]; picked: string[]; onPick: (ids: string[]) => void }) {
  return (
    <fieldset className="planner-projects">
      <legend>Projects</legend>
      {projects.map((p) => (
        <label key={p.id}>
          <input
            type="checkbox"
            checked={picked.includes(p.id)}
            onChange={(e) => onPick(e.target.checked ? [...picked, p.id] : picked.filter((id) => id !== p.id))}
          />
          {p.name}
        </label>
      ))}
    </fieldset>
  );
}

/** A phone's way to add an issue: the grid's entry rows are desktop only. */
function AddSheet({
  projects,
  initialProject,
  area,
  areas,
  onAdded,
  onClose,
}: {
  projects: PlannerProject[];
  initialProject: string | null;
  area: string;
  areas: string[];
  onAdded: () => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: (f: ItemFields) => api.post<{ item: PlannerItem }>("/api/planner", f),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["planner"] });
      onAdded();
    },
  });
  return (
    <Sheet title="Add issue" onClose={onClose}>
      <ItemForm
        initial={{ title: "", kind: "idea", priority: "medium", projectIds: initialProject ? [initialProject] : [], area }}
        projects={projects}
        areas={areas}
        submitLabel="Add issue"
        busy={add.isPending}
        error={errorText(add.error)}
        onSubmit={(f) => add.mutate(f)}
      />
    </Sheet>
  );
}

/** Under "No project": an admin puts every item listed there into a project at once. */
function AssignBar({ total, filters, projects }: { total: number; filters: PlannerFilters; projects: PlannerProject[] }) {
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState("");
  const chosen = projectId || (projects.length === 1 ? projects[0]!.id : "");
  const assign = useMutation({
    mutationFn: () => api.post<{ assigned: number }>(`/api/planner/assign?${writeFilters({ ...filters, page: 1 }).toString()}`, { projectIds: [chosen] }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["planner"] }),
  });
  if (total === 0 && !assign.data) return null;
  return (
    <div className="planner-assign">
      {total > 0 && (
        <>
          <label>
            Put {total === 1 ? "this issue" : `all ${total} issues listed here`} in
            <select value={chosen} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Pick a project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="primary" disabled={!chosen || assign.isPending} onClick={() => assign.mutate()}>
            {assign.isPending ? "Moving…" : "Put in project"}
          </button>
          <p className="muted">Until then only owners and admins see them.</p>
        </>
      )}
      {assign.data && <p role="status">{assign.data.assigned === 1 ? "1 issue was" : `${assign.data.assigned} issues were`} put in the project.</p>}
      {assign.error && (
        <p className="planner-error" role="alert">
          {sentence(errorText(assign.error) ?? "")}
        </p>
      )}
    </div>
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

/** One item over the list: its fields, the controls the person's role allows, and its log. */
function PlannerItemSheet({ id, areas, projects, onClose }: { id: string; areas: string[]; projects: PlannerProject[]; onClose: () => void }) {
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
        projectIds: f.projectIds,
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
              initial={{ title: item.title, kind: item.kind, priority: item.priority, projectIds: item.projects.map((p) => p.id), area: item.area }}
              projects={projects.filter((p) => p.orgId === item.orgId)}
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
                  {itemStatuses(item).map((s) => (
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
  // The time waiting shows under Reported on every screen size (epic #279, design Task 4).
  const wait = timeWaiting(item, localToday());
  return (
    <dl className="planner-fields">
      <dt>Kind</dt>
      <dd>{PLANNER_KIND_LABEL[item.kind]}</dd>
      <dt>Priority</dt>
      <dd>{PLANNER_PRIORITY_LABEL[item.priority]}</dd>
      <dt>Status</dt>
      <dd>{itemStatusLabel(item)}</dd>
      <dt>{item.projects.length > 1 ? "Projects" : "Project"}</dt>
      <dd>{item.projects.map((p) => p.name).join(", ") || "No project"}</dd>
      <dt>Area</dt>
      <dd>{item.area || "No area"}</dd>
      <dt>Reported by</dt>
      <dd>{item.reportedBy}</dd>
      <dt>Reported</dt>
      <dd>
        {formatReportedOn(item.reportedOn)}
        {wait && <span className={`planner-wait-text planner-wait-${wait.band}`}>{wait.text}</span>}
      </dd>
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
            <Link to={conversationPath(item.conversation)}>{item.conversation.title}</Link>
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
function ImportSheet({ projects, onClose }: { projects: PlannerProject[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [projectIds, setProjectIds] = useState<string[]>(projects.length === 1 ? [projects[0]!.id] : []);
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
        projectIds,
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
    if (projectIds.length === 0) return setProblem(PROJECT_REQUIRED_MESSAGE);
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
          <ProjectChecks projects={projects} picked={projectIds} onPick={setProjectIds} />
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
