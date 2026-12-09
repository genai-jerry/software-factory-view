import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ApiError, api } from "../api.js";
import { RepoChip } from "../components/RepoChip.js";
import { SegmentedTabs } from "../components/SegmentedTabs.js";
import { useFocus } from "../lib/filter.js";
import { parseTestPlan, plain } from "../lib/testplan.js";
import type {
  ArtifactView,
  ProjectsData,
  ShapeConversation,
  ShapeConversationSummary,
  SimTestRun,
  TestCaseListRow,
  TestCaseStatus,
  TestCaseView,
  TestsProposal,
  TestsView,
} from "../types.js";
import { Message } from "./Shape.js";

/**
 * Compass → Tests: a project's system tests, by the change they test. Ask
 * about one test or about all of them, have new ones proposed and opened as
 * work, and — where the project has a simulated environment — run one test,
 * or a group, there and see how it went.
 */

export const STATUS_LABEL: Record<TestCaseStatus, string> = {
  passed: "Passed",
  failed: "Failed",
  skipped: "Skipped",
  ready: "Ready to run",
  waiting: "Not ready yet",
};

const STATUS_CHIP: Record<TestCaseStatus, string> = {
  passed: "done",
  failed: "halt",
  skipped: "",
  ready: "decide",
  waiting: "wait",
};

function StatusChip({ status }: { status: TestCaseStatus }) {
  return <span className={`stage-chip ${STATUS_CHIP[status]}`}>{STATUS_LABEL[status]}</span>;
}

function KindChip({ c }: { c: Pick<TestCaseListRow, "execution"> }) {
  if (c.execution?.kind === "simulated") return <span className="badge state">Simulated</span>;
  if (c.execution?.kind === "manual") return <span className="badge" title={c.execution.reason ?? undefined}>By hand</span>;
  return null;
}

/** The newest result for a case: a Compass run's, else the factory's last simulated run. */
export function lastResult(c: Pick<TestCaseListRow, "scenario" | "simulated">, runs: SimTestRun[]): { text: string; failed: boolean; url: string | null } | null {
  for (const r of runs) {
    const hit = r.results?.find((x) => x.name === c.scenario);
    if (hit) return { text: hit.result === "pass" ? "Passed in your last run" : `Failed in your last run`, failed: hit.result !== "pass", url: r.runUrl };
    if (c.scenario && r.scenarios.some((s) => s.name === c.scenario) && r.status !== "completed") {
      return { text: r.status === "in_progress" ? "Running now" : "Waiting to run", failed: false, url: r.runUrl };
    }
  }
  if (c.simulated) return { text: `Last simulated run: ${c.simulated.result}`, failed: c.simulated.result === "failed", url: c.simulated.runUrl };
  return null;
}

/** The project the page is about: the link's, else the focus, else the first. */
function useProject(): { projectId: string; projects: ProjectsData["projects"]; setProject: (id: string) => void; loading: boolean } {
  const focus = useFocus();
  const [params, setParams] = useSearchParams();
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.get<ProjectsData>("/api/projects") });
  const list = projects.data?.projects ?? [];
  const wanted = params.get("project") || focus.project;
  const projectId = list.some((p) => p.id === wanted) ? wanted : (list[0]?.id ?? "");
  return {
    projectId,
    projects: list,
    loading: projects.isLoading,
    setProject: (id) => {
      const next = new URLSearchParams(params);
      next.set("project", id);
      for (const k of ["open", "page", "q", "result", "how"]) next.delete(k);
      setParams(next, { replace: true });
    },
  };
}

const ACTIVE = new Set(["dispatched", "queued", "in_progress"]);

function useRuns(projectId: string) {
  return useQuery({
    queryKey: ["test-runs", projectId],
    queryFn: () => api.get<{ runs: SimTestRun[] }>(`/api/tests/runs?project=${projectId}`),
    enabled: Boolean(projectId),
    refetchInterval: (q) => ((q.state.data?.runs ?? []).some((r) => ACTIVE.has(r.status) || (r.status === "completed" && !r.results && !r.error)) ? 20_000 : false),
  });
}

function useStartRun(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (caseIds: string[]) => api.post<{ runs: SimTestRun[] }>("/api/tests/runs", { projectId, caseIds }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["test-runs", projectId] });
      void qc.invalidateQueries({ queryKey: ["test-case"] });
    },
  });
}

const RUN_NOTE = "Runs wait their turn on the simulated environment. A few tests take minutes; the whole set takes about 50.";

export function TestsPage() {
  const { caseId } = useParams<{ caseId?: string }>();
  if (caseId) return <TestCasePage caseId={caseId} />;
  return <TestsList />;
}

type Filter = "all" | TestCaseStatus;
type KindFilter = "all" | "simulated" | "manual";
type Epic = TestsView["epics"][number];

/** Epics shown per page, cases shown at first inside an opened epic, and cases per page of a search. */
export const EPICS_PER_PAGE = 15;
export const CASES_PER_EPIC = 20;
export const MATCHES_PER_PAGE = 25;

/** The order cases are listed in: what needs a look first. */
const STATUS_ORDER: TestCaseStatus[] = ["failed", "ready", "waiting", "passed", "skipped"];
const SHORT: Record<TestCaseStatus, string> = { failed: "failed", ready: "ready", waiting: "not ready", passed: "passed", skipped: "skipped" };

export const epicKey = (e: Pick<Epic, "id" | "repo">) => e.id ?? `none:${e.repo}`;
const byStatus = (a: TestCaseListRow, b: TestCaseListRow) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);

interface EpicSummary {
  epic: Epic;
  key: string;
  cases: TestCaseListRow[];
  counts: Record<TestCaseStatus, number>;
  simulated: number;
  runnable: string[];
  activity: number;
  bucket: number;
  lastRun: { text: string; failed: boolean; at: string | null } | null;
}

/** Failed first, then ready to run, then the rest; all passed or skipped last. Newest activity first within each. */
export function summarise(epics: Epic[], runs: SimTestRun[]): EpicSummary[] {
  return epics
    .map((epic, i) => {
      const counts = { passed: 0, failed: 0, skipped: 0, ready: 0, waiting: 0 } as Record<TestCaseStatus, number>;
      for (const c of epic.cases) counts[c.status]++;
      const ids = new Set(epic.cases.map((c) => c.id));
      const run = runs.find((r) => r.scenarios.some((s) => s.caseIssueId && ids.has(s.caseIssueId)));
      let lastRun: EpicSummary["lastRun"] = null;
      if (run) {
        const mine = (run.results ?? []).filter((x) => run.scenarios.some((s) => s.name === x.name && s.caseIssueId && ids.has(s.caseIssueId)));
        const failed = mine.filter((x) => x.result !== "pass").length;
        const text = run.results ? (failed === 0 ? "Last run passed" : `Last run: ${failed} of ${mine.length} failed`) : runHeadline(run).text;
        lastRun = { text, failed: failed > 0 || (Boolean(run.error) && !run.results), at: run.at };
      } else {
        const sims = epic.cases.map((c) => c.simulated).filter((s): s is NonNullable<typeof s> => Boolean(s));
        const newest = Math.max(...sims.map((s) => s.run));
        const latest = sims.filter((s) => s.run === newest);
        if (latest.length > 0) {
          const failed = latest.filter((s) => s.result === "failed").length;
          lastRun = { text: failed ? `Last simulated run: ${failed} failed` : "Last simulated run passed", failed: failed > 0, at: null };
        }
      }
      const activity = Math.max(0, ...epic.cases.map((c) => (c.updatedAt ? Date.parse(c.updatedAt) || 0 : 0)), run ? Date.parse(run.at) || 0 : 0);
      const done = counts.passed + counts.skipped === epic.cases.length;
      const bucket = counts.failed > 0 ? 0 : counts.ready > 0 ? 1 : done ? 3 : 2;
      return {
        epic,
        key: epicKey(epic),
        cases: [...epic.cases].sort(byStatus),
        counts,
        simulated: epic.cases.filter((c) => c.execution?.kind === "simulated").length,
        runnable: epic.cases.filter((c) => c.runnable).map((c) => c.id),
        activity,
        bucket,
        lastRun,
        i,
      };
    })
    .sort((a, b) => a.bucket - b.bucket || b.activity - a.activity || a.i - b.i)
    .map(({ i: _i, ...s }) => s);
}

/** Previous / Next with "Page x of y". Renders nothing when everything fits. */
function PageNav({ page, pages, onPage, label }: { page: number; pages: number; onPage: (p: number) => void; label: string }) {
  if (pages <= 1) return null;
  return (
    <nav className="pager tests-pager" aria-label={label}>
      <button type="button" className="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <span className="muted">
        Page {page} of {pages}
      </span>
      <button type="button" className="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </button>
    </nav>
  );
}

function TestsList() {
  const { projectId, projects, setProject, loading } = useProject();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<"tests" | "ask" | "runs">("tests");
  const q = useQuery({
    queryKey: ["tests", projectId],
    queryFn: () => api.get<TestsView>(`/api/tests?project=${projectId}`),
    enabled: Boolean(projectId),
  });
  const runs = useRuns(projectId);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState<Record<string, number>>({});
  const start = useStartRun(projectId);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setPicked(new Set());
    setShown({});
  }, [projectId]);

  // The view lives in the link, so back and refresh keep it.
  const search = params.get("q") ?? "";
  const status = (params.get("result") ?? "all") as Filter;
  const kind = (params.get("how") ?? "all") as KindFilter;
  const opened = new Set((params.get("open") ?? "").split(",").filter(Boolean));
  const pageParam = Math.max(1, Number(params.get("page")) || 1);
  const edit = (change: (p: URLSearchParams) => void, push = false) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        change(next);
        return next;
      },
      { replace: !push },
    );
  const setFilter = (name: "q" | "result" | "how", value: string) =>
    edit((p) => {
      if (!value || value === "all") p.delete(name);
      else p.set(name, value);
      p.delete("page");
    });
  const goTo = (page: number) => {
    edit((p) => (page <= 1 ? p.delete("page") : p.set("page", String(page))), true);
    top.current?.scrollIntoView?.({ block: "start" });
  };
  const toggleEpic = (key: string) =>
    edit((p) => {
      const next = new Set((p.get("open") ?? "").split(",").filter(Boolean));
      if (next.has(key)) next.delete(key);
      else next.add(key);
      if (next.size) p.set("open", [...next].join(","));
      else p.delete("open");
    });

  const data = q.data;
  const runList = useMemo(() => runs.data?.runs ?? [], [runs.data]);
  const hasSim = Boolean(data?.repos.some((r) => r.sim));
  const all = useMemo(() => (data?.epics ?? []).flatMap((e) => e.cases), [data]);
  const summaries = useMemo(() => summarise(data?.epics ?? [], runList), [data, runList]);
  const needle = search.trim().toLowerCase();
  const filtering = Boolean(needle) || status !== "all" || kind !== "all";
  const matches = useMemo(
    () =>
      filtering
        ? summaries
            .flatMap((s) => s.cases.map((c) => ({ c, epic: s.epic.title, epicHit: s.epic.title.toLowerCase().includes(needle) })))
            .filter(
              ({ c, epicHit }) =>
                (status === "all" || c.status === status) && (kind === "all" || c.execution?.kind === kind) && (!needle || epicHit || c.title.toLowerCase().includes(needle)),
            )
            .sort((a, b) => byStatus(a.c, b.c))
        : [],
    [filtering, summaries, needle, status, kind],
  );
  const size = filtering ? MATCHES_PER_PAGE : EPICS_PER_PAGE;
  const total = filtering ? matches.length : summaries.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(pageParam, pages);
  const count = (s: TestCaseStatus) => all.filter((c) => c.status === s).length;
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  /** Tick (or untick) a batch at once: an epic, or everything in view. */
  const pickMany = (ids: string[], on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      for (const id of ids) {
        if (on) n.add(id);
        else n.delete(id);
      }
      return n;
    });
  const run = (ids: string[]) =>
    start.mutate(ids, {
      onSuccess: () => {
        setPicked(new Set());
        setTab("runs");
      },
    });
  const canPick = Boolean(data?.canRun && hasSim);
  // Every runnable test in view: the matches when searching or filtering, else every epic.
  const inView = filtering ? matches.map((m) => m.c) : summaries.flatMap((s) => s.cases);
  const runnableInView = canPick ? inView.filter((c) => c.runnable).map((c) => c.id) : [];
  const allInViewPicked = runnableInView.length > 0 && runnableInView.every((id) => picked.has(id));

  const caseRow = (c: TestCaseListRow, epic?: string) => {
    const last = lastResult(c, runList);
    const selectable = Boolean(data?.canRun && c.runnable);
    return (
      <li key={c.id} className="tests-row">
        {canPick && (
          <input
            type="checkbox"
            checked={picked.has(c.id)}
            disabled={!selectable}
            onChange={() => toggle(c.id)}
            aria-label={`Select ${c.title}`}
            title={selectable ? undefined : "Only simulated tests can run here"}
          />
        )}
        <div className="tests-row-main">
          <Link to={`/tests/${c.id}?project=${projectId}`} className="wrap-anywhere">
            {c.title}
          </Link>
          {epic && <div className="muted tests-row-epic wrap-anywhere">{epic}</div>}
          <div className="meta">
            <StatusChip status={c.status} />
            <KindChip c={c} />
            {last && <span className={last.failed ? "tests-last failed" : "tests-last"}>{last.text}</span>}
          </div>
        </div>
        {selectable && (
          <button type="button" className="secondary" disabled={start.isPending} onClick={() => run([c.id])} aria-label={`Run ${c.title}`}>
            Run
          </button>
        )}
      </li>
    );
  };

  return (
    <div className="tests-page">
      <h1>Tests</h1>
      <p className="muted">Every system test of a project. Ask what they cover, find what is missing, and add new ones.</p>
      {projects.length > 1 && (
        <label className="tests-project">
          Project{" "}
          <select value={projectId} onChange={(e) => setProject(e.target.value)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {!loading && projects.length === 0 && <p className="banner info">No projects yet. Group repositories into a project in Settings to see their tests.</p>}
      {q.isError && <p className="banner error">{(q.error as Error).message}</p>}
      {projectId && (
        <SegmentedTabs
          ariaLabel="Tests"
          value={tab}
          onChange={setTab}
          items={[
            { id: "tests", label: `Tests${all.length ? ` (${all.length})` : ""}` },
            { id: "ask", label: "Ask" },
            ...(hasSim || runList.length > 0 ? [{ id: "runs" as const, label: "Runs" }] : []),
          ]}
        />
      )}
      {tab === "tests" && data && (
        <>
          {data.simError && <p className="banner info">{data.simError}</p>}
          {all.length === 0 ? (
            <p className="muted">No system tests in this project yet. The factory writes them when it plans a change with tests on.</p>
          ) : (
            <>
              <p className="muted tests-counts">
                {count("passed")} passed · {count("failed")} failed · {count("ready")} ready to run · {count("waiting")} not ready
                {count("skipped") > 0 ? ` · ${count("skipped")} skipped` : ""}
              </p>
              <div className="tests-filters" ref={top}>
                <input type="search" value={search} onChange={(e) => setFilter("q", e.target.value)} placeholder="Search tests" aria-label="Search tests" />
                <select value={status} onChange={(e) => setFilter("result", e.target.value)} aria-label="Result">
                  <option value="all">Any result</option>
                  {(Object.keys(STATUS_LABEL) as TestCaseStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
                <select value={kind} onChange={(e) => setFilter("how", e.target.value)} aria-label="How it runs">
                  <option value="all">Simulated or by hand</option>
                  <option value="simulated">Simulated</option>
                  <option value="manual">By hand</option>
                </select>
              </div>
              {runnableInView.length > 0 && (
                <div className="dep-actions tests-select-all">
                  <button type="button" className="secondary" onClick={() => pickMany(runnableInView, !allInViewPicked)}>
                    {allInViewPicked
                      ? "Clear the selection"
                      : `Select all ${runnableInView.length} simulated ${filtering ? "matching " : ""}${runnableInView.length === 1 ? "test" : "tests"}`}
                  </button>
                </div>
              )}
              {filtering ? (
                <section className="card tests-matches" aria-label="Matching tests">
                  <p className="muted">
                    {matches.length === 0 ? "No test matches." : `${matches.length} matching ${matches.length === 1 ? "test" : "tests"}`}
                  </p>
                  {matches.length > 0 && <ul className="tests-list">{matches.slice((page - 1) * size, page * size).map((m) => caseRow(m.c, m.epic))}</ul>}
                </section>
              ) : (
                <ul className="tests-epics">
                  {summaries.slice((page - 1) * size, page * size).map((s) => {
                    const open = opened.has(s.key);
                    const limit = shown[s.key] ?? CASES_PER_EPIC;
                    const left = s.cases.length - limit;
                    const parts = STATUS_ORDER.filter((x) => s.counts[x] > 0).map((x) => `${s.counts[x]} ${SHORT[x]}`);
                    const groupRun = s.runnable.length > 0 && Boolean(data.canRun);
                    const panel = `tests-epic-${s.key}`;
                    return (
                      <li key={s.key}>
                        <section className={`card tests-epic${open ? " open" : ""}`} aria-label={s.epic.title}>
                          <div className="tests-epic-top">
                          {canPick && (
                            <input
                              type="checkbox"
                              className="tests-epic-pick"
                              checked={s.runnable.length > 0 && s.runnable.every((id) => picked.has(id))}
                              ref={(el) => {
                                if (el) el.indeterminate = s.runnable.some((id) => picked.has(id)) && !s.runnable.every((id) => picked.has(id));
                              }}
                              disabled={s.runnable.length === 0}
                              onChange={(e) => pickMany(s.runnable, e.target.checked)}
                              aria-label={`Select every simulated test in ${s.epic.title}`}
                              title={s.runnable.length === 0 ? "No simulated tests in this epic" : undefined}
                            />
                          )}
                          <button type="button" className="tests-epic-head" aria-expanded={open} aria-controls={panel} onClick={() => toggleEpic(s.key)}>
                            <span className="tests-epic-caret" aria-hidden="true">
                              {open ? "▾" : "▸"}
                            </span>
                            <span className="tests-epic-title wrap-anywhere">{s.epic.title}</span>
                          </button>
                          </div>
                          <div className="meta tests-epic-meta">
                            <RepoChip fullName={s.epic.repo} />
                            <span className={s.counts.failed ? "tests-fail" : undefined}>{parts.join(" · ")}</span>
                            {s.simulated > 0 && <span className="muted">{s.simulated} simulated</span>}
                            {s.lastRun && (
                              <span className={s.lastRun.failed ? "tests-last failed" : "tests-last"}>
                                {s.lastRun.text}
                                {s.lastRun.at ? ` · ${new Date(s.lastRun.at).toLocaleString()}` : ""}
                              </span>
                            )}
                            {!s.epic.open && <span className="muted">shipped</span>}
                            {s.epic.plan && !s.epic.plan.merged && <span className="muted">plan not merged yet</span>}
                          </div>
                          {open && (
                            <div id={panel}>
                              {groupRun && (
                                <div className="dep-actions tests-epic-actions">
                                  <button type="button" className="secondary" disabled={start.isPending} onClick={() => run(s.runnable)}>
                                    Run this epic's simulated tests ({s.runnable.length})
                                  </button>
                                </div>
                              )}
                              <ul className="tests-list">{s.cases.slice(0, limit).map((c) => caseRow(c))}</ul>
                              {left > 0 && (
                                <button type="button" className="secondary tests-more" onClick={() => setShown((m) => ({ ...m, [s.key]: limit + CASES_PER_EPIC }))}>
                                  Show {Math.min(CASES_PER_EPIC, left)} more ({left} left)
                                </button>
                              )}
                            </div>
                          )}
                        </section>
                      </li>
                    );
                  })}
                </ul>
              )}
              <PageNav page={page} pages={pages} onPage={goTo} label={filtering ? "Pages of matching tests" : "Pages of epics"} />
              {start.error && <p className="banner error">{(start.error as Error).message}</p>}
              {picked.size > 0 && (
                <div className="tests-runbar" role="region" aria-label="Selected tests">
                  <span>{picked.size} selected</span>
                  <button type="button" disabled={start.isPending} onClick={() => run([...picked])}>
                    {start.isPending ? "Starting…" : "Run selected"}
                  </button>
                  <button type="button" className="secondary" onClick={() => setPicked(new Set())}>
                    Clear
                  </button>
                </div>
              )}
              {hasSim && data.canRun && <p className="muted">{RUN_NOTE}</p>}
            </>
          )}
        </>
      )}
      {tab === "ask" && data && <TestsChat projectId={projectId} repos={data.repos.map((r) => ({ id: r.id, fullName: r.fullName }))} />}
      {tab === "runs" && <RunList runs={runList} loading={runs.isLoading} />}
    </div>
  );
}

/* ----------------------------------- one test ----------------------------------- */

function TestCasePage({ caseId }: { caseId: string }) {
  const q = useQuery({
    queryKey: ["test-case", caseId],
    queryFn: () => api.get<TestCaseView>(`/api/tests/cases/${caseId}`),
    refetchInterval: (query) => ((query.state.data?.runs ?? []).some((r) => ACTIVE.has(r.status)) ? 20_000 : false),
  });
  const data = q.data;
  const planPath = data?.epic.plan?.path ?? null;
  const planDoc = useQuery({
    queryKey: ["artifact", data?.epic.id, planPath],
    queryFn: () => api.get<ArtifactView>(`/api/epics/${data!.epic.id}/artifact?path=${encodeURIComponent(planPath!)}`),
    enabled: Boolean(data?.epic.id && planPath),
    retry: false,
  });
  const planned = planDoc.data && data?.case.caseId ? parseTestPlan(planDoc.data.markdown).cases.get(data.case.caseId) : undefined;
  const start = useStartRun(data?.project.id ?? "");
  const projectRepos = useQuery({
    queryKey: ["tests", data?.project.id],
    queryFn: () => api.get<TestsView>(`/api/tests?project=${data!.project.id}`),
    enabled: Boolean(data?.project.id),
  });

  if (q.isError) {
    const err = q.error as ApiError;
    return <p className="banner error">{err.status === 404 ? "This test is not in any of your projects." : err.message}</p>;
  }
  if (!data) return <p className="muted">Loading…</p>;
  const c = data.case;
  return (
    <div className="tests-page">
      <p className="crumb">
        <Link to={`/tests?project=${data.project.id}`}>Tests</Link> › <span className="wrap-anywhere">{data.epic.title}</span>
      </p>
      <h1 className="wrap-anywhere">{c.title}</h1>
      <p className="meta">
        <StatusChip status={c.status} />
        <KindChip c={c} />
        <RepoChip fullName={c.repo} />
        <a href={c.htmlUrl} target="_blank" rel="noreferrer">
          Open on GitHub
        </a>
      </p>
      {c.execution?.kind === "manual" && c.execution.reason && <p className="muted">Run by hand: {c.execution.reason}</p>}

      <section className="card" aria-labelledby="what">
        <h2 id="what">What it checks</h2>
        {planned && (planned.steps.length > 0 || planned.expected) ? (
          <div className="tc-steps">
            {planned.preconditions && (
              <p>
                <strong>Before:</strong> {plain(planned.preconditions)}
              </p>
            )}
            {planned.steps.length > 0 && (
              <ol>
                {planned.steps.map((s, i) => (
                  <li key={i}>{plain(s)}</li>
                ))}
              </ol>
            )}
            {planned.expected && (
              <p>
                <strong>Expect:</strong> {plain(planned.expected)}
              </p>
            )}
          </div>
        ) : (
          <div className="markdown-body wrap-anywhere" dangerouslySetInnerHTML={{ __html: data.bodyHtml || "<p>The steps are in the test plan on GitHub.</p>" }} />
        )}
      </section>

      {data.scenario && (
        <section className="card" aria-labelledby="scenario">
          <h2 id="scenario">Simulated scenario</h2>
          <p className="muted wrap-anywhere">
            <code>{data.scenario.path}</code>
            {data.scenario.ref ? ` on ${data.scenario.ref}` : ""}
          </p>
          {data.scenario.content ? (
            <pre className="scroll-x tests-scenario" tabIndex={0} aria-label="The scenario file">{pretty(data.scenario.content)}</pre>
          ) : (
            <p className="muted">The scenario file is not written yet.</p>
          )}
          {data.canRun && (
            <div className="dep-actions">
              <button type="button" disabled={start.isPending} onClick={() => start.mutate([c.id])}>
                {start.isPending ? "Starting…" : "Run in the simulated environment"}
              </button>
              <span className="muted">{RUN_NOTE}</span>
            </div>
          )}
          {start.error && <p className="banner error">{(start.error as Error).message}</p>}
        </section>
      )}

      {data.runs.length > 0 && (
        <section className="card" aria-labelledby="runs">
          <h2 id="runs">Runs from Compass</h2>
          <RunList runs={data.runs} loading={false} />
        </section>
      )}

      <section className="card" aria-labelledby="ask">
        <h2 id="ask">Ask about this test</h2>
        <TestsChat caseId={c.id} projectId={data.project.id} repos={(projectRepos.data?.repos ?? []).map((r) => ({ id: r.id, fullName: r.fullName }))} />
      </section>

      {data.history.length > 0 && (
        <section className="card" aria-labelledby="history">
          <h2 id="history">History</h2>
          <ol className="tests-history">
            {data.history.map((h, i) => (
              <li key={i}>
                <p className="muted">
                  {h.isAgent ? "The factory" : (h.author ?? "Someone")} · {new Date(h.at).toLocaleString()}
                </p>
                <div className="markdown-body wrap-anywhere" dangerouslySetInnerHTML={{ __html: h.bodyHtml }} />
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/* ----------------------------------- runs ----------------------------------- */

export function runHeadline(r: SimTestRun): { text: string; chip: string } {
  if (r.status === "dispatched") return { text: "Starting", chip: "wait" };
  if (r.status === "queued") return { text: "Waiting its turn", chip: "wait" };
  if (r.status === "in_progress") return { text: "Running", chip: "decide" };
  if (r.results) {
    const failed = r.results.filter((x) => x.result !== "pass").length;
    return failed === 0 ? { text: "Passed", chip: "done" } : { text: `${failed} of ${r.results.length} failed`, chip: "halt" };
  }
  if (r.error) return { text: "No result", chip: "halt" };
  return { text: "Reading the result", chip: "wait" };
}

export function RunList({ runs, loading }: { runs: SimTestRun[]; loading: boolean }) {
  if (loading) return <p className="muted">Reading…</p>;
  if (runs.length === 0) return <p className="muted">No runs started from Compass yet.</p>;
  return (
    <ul className="tests-runs">
      {runs.map((r) => {
        const head = runHeadline(r);
        return (
          <li key={r.id} className="tests-run">
            <p className="meta">
              <span className={`stage-chip ${head.chip}`}>{head.text}</span>
              <span className="muted">
                {r.by} · {new Date(r.at).toLocaleString()}
              </span>
              {r.runUrl && (
                <a href={r.runUrl} target="_blank" rel="noreferrer">
                  Open the run
                </a>
              )}
            </p>
            <ul className="tests-run-cases">
              {r.scenarios.map((s) => {
                const res = r.results?.find((x) => x.name === s.name);
                return (
                  <li key={s.name} className="wrap-anywhere">
                    {s.caseIssueId ? <Link to={`/tests/${s.caseIssueId}`}>{s.title ?? s.name}</Link> : (s.title ?? s.name)}
                    {res && (
                      <>
                        {" — "}
                        <strong className={res.result === "pass" ? "tests-pass" : "tests-fail"}>
                          {res.result === "pass" ? "passed" : res.result === "missing" ? "not in the report" : "failed"}
                        </strong>
                        {res.failures.length > 0 && (
                          <ul>
                            {res.failures.map((f, i) => (
                              <li key={i}>{f}</li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            {r.error && <p className="muted">{r.error}</p>}
          </li>
        );
      })}
    </ul>
  );
}

/* ----------------------------------- the talk ----------------------------------- */

const PROJECT_SUGGESTIONS = ["What do the tests cover today?", "Which scenarios are missing?", "Which tests failed lately, and why?"];
const CASE_SUGGESTIONS = ["What does this test check?", "What does its scenario leave out?", "What related cases are missing?"];

/**
 * A talk about the tests: across the project, or about one case. It runs on
 * the Shape machinery (a `tests` conversation); the newest one is picked up
 * again, and New chat starts another.
 */
export function TestsChat({ projectId, caseId, repos }: { projectId: string; caseId?: string; repos: Array<{ id: string; fullName: string }> }) {
  const qc = useQueryClient();
  const listKey = ["shape", "tests", projectId, caseId ?? "none"];
  const list = useQuery({
    queryKey: listKey,
    queryFn: () => api.get<{ conversations: ShapeConversationSummary[] }>(`/api/shape?kind=tests&caseId=${caseId ?? "none"}${caseId ? "" : `&projectId=${projectId}`}`),
    enabled: Boolean(projectId || caseId),
  });
  const [fresh, setFresh] = useState(false);
  const [convId, setConvId] = useState<string | null>(null);
  const current = convId ?? (fresh ? null : (list.data?.conversations[0]?.id ?? null));
  const conv = useQuery({
    queryKey: ["shape", current],
    queryFn: () => api.get<ShapeConversation>(`/api/shape/${current}`),
    enabled: Boolean(current),
    refetchInterval: (q) => ((q.state.data?.messages ?? []).some((m) => m.status === "pending") ? 3_000 : false),
  });
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: async (body: string) => {
      let id = current;
      if (!id) {
        id = (await api.post<{ id: string }>("/api/shape", caseId ? { kind: "tests", caseId } : { kind: "tests", projectId })).id;
        setConvId(id);
        setFresh(false);
      }
      await api.post(`/api/shape/${id}/messages`, { text: body, attachmentIds: [] });
      return id;
    },
    onSuccess: (id) => {
      setText("");
      void qc.invalidateQueries({ queryKey: ["shape", id] });
      void qc.invalidateQueries({ queryKey: listKey });
    },
  });
  const retry = useMutation({
    mutationFn: (messageId: string) => api.post(`/api/shape/${current}/messages/${messageId}/retry`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["shape", current] }),
  });

  const messages = current ? (conv.data?.messages ?? []) : [];
  const answering = messages.some((m) => m.status === "pending");
  const lastProposal = [...messages].reverse().find((m) => m.testsProposal)?.id;
  const submit = (body: string) => {
    const t = body.trim();
    if (!t || send.isPending || answering) return;
    send.mutate(t);
  };
  const err = (send.error ?? retry.error) as ApiError | null;

  return (
    <div className="tests-chat">
      {messages.length === 0 && (
        <div className="shape-suggestions">
          {(caseId ? CASE_SUGGESTIONS : PROJECT_SUGGESTIONS).map((s) => (
            <button key={s} type="button" className="secondary" onClick={() => submit(s)} disabled={send.isPending}>
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="shape-messages">
        {messages.map((m, i) => (
          <Message
            key={m.id}
            m={m}
            index={i}
            first={i === 1}
            onRetry={(id) => retry.mutate(id)}
            retrying={retry.isPending}
            card={m.testsProposal && m.id === lastProposal && current ? <AddTestsCard convId={current} messageId={m.id} proposal={m.testsProposal} repos={repos} /> : null}
          />
        ))}
      </div>
      {err && <p className="banner error">{err.message}</p>}
      <form
        className="shape-composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          placeholder={caseId ? "Ask about this test" : "Ask about the tests, or brainstorm new ones"}
          aria-label={caseId ? "Ask about this test" : "Ask about the tests"}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit(text);
            }
          }}
        />
        <div className="dep-actions">
          <button type="submit" disabled={send.isPending || answering || !text.trim()}>
            {send.isPending ? "Sending…" : "Send"}
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setConvId(null);
                setFresh(true);
              }}
            >
              New chat
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

/** Claude's proposed cases, and the button that opens them as work. Replying "yes" does nothing. */
export function AddTestsCard({
  convId,
  messageId,
  proposal,
  repos,
}: {
  convId: string;
  messageId: string;
  proposal: TestsProposal;
  repos: Array<{ id: string; fullName: string }>;
}) {
  const initial = repos.find((r) => r.fullName === proposal.repo)?.id ?? repos[0]?.id ?? "";
  const [repoId, setRepoId] = useState(initial);
  useEffect(() => {
    if (!repoId && initial) setRepoId(initial);
  }, [initial, repoId]);
  const add = useMutation({
    mutationFn: () => api.post<{ htmlUrl: string; title: string }>(`/api/shape/${convId}/tests`, { messageId, repoId }),
  });
  return (
    <section className="shape-proposal" aria-label="Proposed tests">
      <h4 className="wrap-anywhere">{proposal.title}</h4>
      <ol>
        {proposal.cases.map((c, i) => (
          <li key={i} className="wrap-anywhere">
            {c.title} <span className="muted">({c.simulated ? "simulated" : "by hand"})</span>
            {c.expected && <div className="muted">Expect: {c.expected}</div>}
          </li>
        ))}
      </ol>
      {add.data ? (
        <p>
          Opened as work.{" "}
          <a href={add.data.htmlUrl} target="_blank" rel="noreferrer">
            See it on GitHub
          </a>
          . The factory adds the tests through its usual steps.
        </p>
      ) : (
        <div className="dep-actions">
          {repos.length > 1 && (
            <select value={repoId} onChange={(e) => setRepoId(e.target.value)} aria-label="Repository the tests go in">
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.fullName}
                </option>
              ))}
            </select>
          )}
          <button type="button" disabled={add.isPending || !repoId} onClick={() => add.mutate()}>
            {add.isPending ? "Opening…" : "Add these tests"}
          </button>
        </div>
      )}
      {add.error && <p className="banner error">{(add.error as Error).message}</p>}
    </section>
  );
}
