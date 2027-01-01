import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api.js";
import { EpicQuestions } from "../components/EpicQuestions.js";
import { TokenWaitBanner } from "../components/PersonalToken.js";
import { RepoChip } from "../components/RepoChip.js";
import { EXPEDITE_BADGE, EXPEDITE_TITLE, namesOf, peopleLabel, plainTitle } from "../lib/labels.js";
import { STAGES, STAGE_LABEL, stageOf, type Stage } from "../lib/work.js";
import { caseIdOf, parseTestPlan, plain, type PlanCase, type TestPlan } from "../lib/testplan.js";
import type { ArtifactView, EpicWorkspace, Me } from "../types.js";
import { ThreadsTab } from "./EpicWorkspace.js";
import { QaPanel } from "./QaPanel.js";
import { ReportBug, TestVerdict } from "./SystemTests.js";
import { ReleaseBoard, StagingRelease } from "./ReleaseBoard.js";
import { BuildBoard } from "./BuildBoard.js";
import { ClarifyBoard, DesignBoard } from "./PlanBoards.js";

/**
 * One work item, stage by stage (redesign boards 4–8). The page is the
 * stage's decision: the header and the rail are the same everywhere, and the
 * body is what a person has to do at this stage. Test is built in the
 * redesign's shape; the other stages show the existing panels under the new
 * header until their boards land. The engineers' workspace stays at
 * `/epics/:id`.
 */
export function WorkItemPage({ me: _me }: { me: Me }) {
  const { id = "" } = useParams();
  const [search] = useSearchParams();
  const ws = useQuery({
    queryKey: ["epic", id],
    queryFn: () => api.get<EpicWorkspace>(`/api/epics/${id}`),
    refetchInterval: 30_000,
  });
  if (ws.isError) return <div className="banner error">{(ws.error as ApiError).message}</div>;
  if (!ws.data) return <p className="muted">Loading…</p>;
  const data = ws.data;
  if (/^test\(\d+\)/i.test(data.epic.title)) return <CaseItemPage data={data} />;
  const cases = data.tasks.filter((t) => t.kind === "test");
  const stage = stageFor(data, cases);
  // A finished stage can be opened to read what was done there (?stage=clarify);
  // the current one is the default, and a stage not reached yet cannot be opened.
  const asked = search.get("stage") as Stage | null;
  const at = stage ? STAGES.indexOf(stage) : -1;
  const viewing: Stage | null = asked && STAGES.includes(asked) && STAGES.indexOf(asked) < at ? asked : stage;
  const past = viewing !== stage;

  return (
    <div className="work-item">
      <p className="crumb">
        <Link to="/">Work</Link> › {plainTitle(data.epic.title)}
      </p>
      <header className="wi-head">
        <h1>{plainTitle(data.epic.title)}</h1>
        <p className="muted wi-meta">
          <RepoChip fullName={data.repo.fullName} />
          {data.epic.author && <> · added by {data.epic.author}</>}
          {data.rollup.total > 0 && <> · {data.rollup.total} task{data.rollup.total === 1 ? "" : "s"}</>}
          {data.expedite.on && (
            <>
              {" "}
              <span className="badge expedite" title={EXPEDITE_TITLE}>
                {EXPEDITE_BADGE}
              </span>
            </>
          )}
          {" · "}
          <a href={data.epic.htmlUrl} target="_blank" rel="noreferrer">
            Open on GitHub
          </a>
          {" · "}
          <Link to={`/epics/${data.epic.id}`}>Engineers' view</Link>
        </p>
      </header>
      <TokenWaitBanner workId={data.epic.id} />
      <StageRail current={stage} viewing={viewing} state={data.epic.state} />
      {past && viewing && (
        <p className="wi-past" role="status">
          <span className="stage-chip done">Done</span> You are reading what was done at <strong>{STAGE_LABEL[viewing]}</strong>.{" "}
          <Link to="?">Back to {stage ? STAGE_LABEL[stage] : "where it is now"}</Link>
        </p>
      )}
      <FactoryQuiet data={data} />
      {!past && <EpicQuestions data={data} />}

      <div className="wi-body">
        <div className="wi-main">
          {viewing === "test" ? (
            <TestBoard data={data} cases={cases} />
          ) : viewing === "release" ? (
            <ReleaseBoard data={data} />
          ) : viewing === "build" ? (
            <BuildBoard data={data} past={past} />
          ) : viewing === "clarify" ? (
            <ClarifyBoard data={data} past={past} />
          ) : viewing === "design" ? (
            <DesignBoard data={data} past={past} />
          ) : (
            <section className="card">
              <h2>{peopleLabel(data.epic.state)}</h2>
              <p>{data.epic.nextStep.how}</p>
              <ThreadsTab data={data} />
            </section>
          )}
        </div>
        <aside className="wi-side">
          <section className="card">
            <h2>Ask the factory</h2>
            <p className="muted">
              About this item, from the write-up, the conversation and the code. <DiscussInShape epicId={data.epic.id} />
            </p>
            <QaPanel scope={{ kind: "epic", id: data.epic.id }} />
          </section>
        </aside>
      </div>
    </div>
  );
}

/** The states where the factory, not a person, is meant to act next. */
const FACTORY_ACTS = new Set(["factory:intake", "factory:spec-approved", "factory:planned", "factory:design-approved"]);
const QUIET_AFTER_MS = 10 * 60_000;

function sinceText(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"}`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"}`;
}

/** The item's last run, when it failed (GET /api/epics/:id/failed-run). */
interface FailedRun {
  runId: string | null;
  outOfTime: boolean;
  finishedAt: string;
  retrying: boolean;
  pullUrl: string | null;
}

function RunStarted() {
  return (
    <div className="banner success" role="status">
      Started. The factory is on it; this page updates as it runs.
    </div>
  );
}

/** The last run failed and nothing runs now: how it ended, what happens next, and a way to go again at once. */
function RunFailed({ failed, start }: { failed: FailedRun; start: { mutate: () => void; isPending: boolean; isError: boolean; error: unknown } }) {
  const ago = sinceText(Date.now() - new Date(failed.finishedAt).getTime());
  return (
    <div className="banner warn" role="status">
      The last run {failed.outOfTime ? "ran out of time" : "failed"} {ago} ago.{" "}
      {failed.pullUrl ? (
        <>
          It had already opened a <a href={failed.pullUrl} target="_blank" rel="noreferrer">pull request</a>: review that.
        </>
      ) : (
        <>
          {failed.retrying ? "The factory tries again by itself." : "The factory has stopped trying by itself."}{" "}
          <button type="button" className="link" disabled={start.isPending} onClick={() => start.mutate()}>
            {start.isPending ? "Starting…" : "Try again now"}
          </button>
        </>
      )}
      {failed.runId && (
        <>
          {" "}
          <Link to={`/runs/${failed.runId}`}>See the run</Link>
        </>
      )}
      {start.isError && <> {(start.error as ApiError).message}</>}
    </div>
  );
}

/**
 * The item waits on the factory, nothing is running on it, and it has been
 * that way for a while: say so, and offer to start the role by hand. This is
 * what a missed hand-off looks like from the page; without it the item
 * reads exactly like one the factory is busy on.
 */
function FactoryQuiet({ data }: { data: EpicWorkspace }) {
  const qc = useQueryClient();
  const [started, setStarted] = useState(false);
  const start = useMutation({
    mutationFn: () => api.post<{ role: string }>(`/api/epics/${data.epic.id}/start`),
    onSuccess: () => {
      setStarted(true);
      setTimeout(() => void qc.invalidateQueries({ queryKey: ["epic", data.epic.id] }), 4_000);
    },
  });
  const state = data.epic.state ?? "";
  const idle = data.epic.open && !data.epic.running;
  const failedRun = useQuery({
    queryKey: ["failed-run", data.epic.id],
    queryFn: () => api.get<{ failed: FailedRun | null }>(`/api/epics/${data.epic.id}/failed-run`),
    enabled: idle && (FACTORY_ACTS.has(state) || state === "factory:fast-track"),
    refetchInterval: 60_000,
  });
  if (!idle) return null;
  const failed = failedRun.data?.failed;
  if (failed && !started) return <RunFailed failed={failed} start={start} />;
  if (started && state === "factory:fast-track") return <RunStarted />;
  if (!FACTORY_ACTS.has(state)) return null;
  // At design-approved the Dispatcher's output is on the tasks, so "nothing
  // started" means no task has moved at all.
  if (state === "factory:design-approved" && data.rollup.ready + data.rollup.inFlight + data.rollup.done > 0) return null;
  const since = data.epic.inStateSince ? Date.now() - new Date(data.epic.inStateSince).getTime() : 0;
  if (!started && since < QUIET_AFTER_MS) return null;
  if (started) return <RunStarted />;
  return (
    <div className="banner warn" role="status">
      Nothing has started on this in {sinceText(since)}. The factory should have picked it up by itself.{" "}
      <button type="button" className="link" disabled={start.isPending} onClick={() => start.mutate()}>
        {start.isPending ? "Starting…" : "Start it"}
      </button>
      {start.isError && <> {(start.error as ApiError).message}</>}
    </div>
  );
}

/**
 * The stage from the label and the rollup, with one correction the rollup
 * cannot make: an epic whose cases are runnable, failed or awaiting a re-test
 * is at Test even when the Console has not linked the cases to it.
 */
function stageFor(data: EpicWorkspace, cases: EpicWorkspace["tasks"]): Stage | null {
  const base = stageOf(data.epic.state, data.rollup);
  if (base !== "build") return base;
  const codeTasks = data.tasks.filter((t) => t.kind !== "test" && t.open);
  const stillBuilding = codeTasks.some((t) =>
    ["factory:ready", "factory:in-review", "factory:in-test", "factory:blocked"].includes(t.state ?? ""),
  );
  const testing = cases.some((c) => c.open && ["factory:manual-test", "factory:test-failed"].includes(c.state ?? ""));
  const retest = data.bugs.rows.some((b) => b.open && b.state === "factory:bug-retest");
  return !stillBuilding && (testing || retest) ? "test" : base;
}

function StageRail({ current, viewing, state }: { current: Stage | null; viewing: Stage | null; state: string | null }) {
  const at = current ? STAGES.indexOf(current) : -1;
  return (
    <nav aria-label="Stage" className="wi-rail">
      {STAGES.map((s, i) => {
        const cls = `wi-stage${i < at ? " done" : i === at ? " now" : ""}${s === viewing ? " viewing" : ""}`;
        const inner = (
          <>
            <span className="dot" />
            {STAGE_LABEL[s]}
          </>
        );
        // Done and current stages open their board; later ones have nothing to show yet.
        return i <= at ? (
          <Link
            key={s}
            to={i === at ? "?" : `?stage=${s}`}
            className={cls}
            aria-current={i === at ? "step" : undefined}
            title={i < at ? `See what was done at ${STAGE_LABEL[s]}` : undefined}
          >
            {inner}
          </Link>
        ) : (
          <span key={s} className={cls}>
            {inner}
          </span>
        );
      })}
      {at < 0 && <span className="stage-chip halt">{peopleLabel(state)}</span>}
    </nav>
  );
}

type CaseRow = EpicWorkspace["tasks"][number];

function verdictOf(c: CaseRow): "passed" | "failed" | "runnable" | "pending" | "skipped" {
  // Skipped is done, not passed: it never counts as proof.
  if (c.state === "factory:test-skipped") return "skipped";
  if (c.state === "factory:test-passed" || (!c.open && c.state !== "factory:test-failed")) return "passed";
  if (c.state === "factory:test-failed") return "failed";
  if (c.state === "factory:manual-test") return "runnable";
  return "pending";
}

/** The longer conversation: Shape, about this epic — the existing one, or a new one. */
function DiscussInShape({ epicId }: { epicId: string }) {
  const navigate = useNavigate();
  const go = useMutation({
    mutationFn: async () => {
      const existing = await api.get<{ conversations: Array<{ id: string }> }>(`/api/shape?epicId=${encodeURIComponent(epicId)}`);
      const first = existing.conversations[0];
      if (first) return first.id;
      const created = await api.post<{ id: string }>("/api/shape", { epicId });
      return created.id;
    },
    onSuccess: (id) => navigate(`/shape/${id}`),
  });
  return (
    <button type="button" className="link" onClick={() => go.mutate()} disabled={go.isPending}>
      {go.isPending ? "Opening…" : "Discuss in Shape"}
    </button>
  );
}

/**
 * One test case opened on its own — from the Work list, where a case whose
 * epic the Console could not link is filed by its title. The page is the
 * case's own card: its steps from the epic's plan (found by the epic number
 * in the title) and the Pass / Fail verdict, with a way to the epic's Test
 * board.
 */
export function CaseItemPage({ data }: { data: EpicWorkspace }) {
  const m = data.epic.title.match(/^test\((\d+)\)/i);
  const epicNumber = m ? Number(m[1]) : null;
  const board = useQuery({
    queryKey: ["board-cards"],
    queryFn: () => api.get<{ cards: Array<{ epicId: string; number: number; repo: string; title: string }> }>("/api/board"),
    enabled: epicNumber !== null,
  });
  const parentCard = board.data?.cards.find((c) => c.repo === data.repo.fullName && c.number === epicNumber) ?? null;
  const parent = useQuery({
    queryKey: ["epic", parentCard?.epicId],
    queryFn: () => api.get<EpicWorkspace>(`/api/epics/${parentCard!.epicId}`),
    enabled: parentCard !== null,
  });
  const planPath = parent.data?.systemTests.plan?.path ?? null;
  const planDoc = useQuery({
    queryKey: ["artifact", parentCard?.epicId, planPath],
    queryFn: () => api.get<ArtifactView>(`/api/epics/${parentCard!.epicId}/artifact?path=${encodeURIComponent(planPath!)}`),
    enabled: parentCard !== null && planPath !== null,
    retry: false,
  });
  const plan: TestPlan | null = planDoc.data ? parseTestPlan(planDoc.data.markdown) : null;
  const row: CaseRow = {
    id: data.epic.id,
    number: data.epic.number,
    title: data.epic.title,
    kind: "test",
    caseId: caseIdOf(data.epic.title, null) ?? null,
    state: data.epic.state,
    open: data.epic.open,
    htmlUrl: data.epic.htmlUrl,
    blockedBy: [],
    blocks: [],
    nextStep: data.epic.nextStep,
    startStatus: "none" as CaseRow["startStatus"],
    approvable: false,
  };
  const verdict = verdictOf(row);
  const title = plainTitle(data.epic.title).replace(/^(?:ST|TC)-\d+\s*/, "");
  return (
    <div className="work-item">
      <p className="crumb">
        <Link to="/">Work</Link>
        {parentCard && (
          <>
            {" › "}
            <Link to={`/work/${parentCard.epicId}`}>{parentCard.title}</Link>
          </>
        )}
        {" › "}
        {title}
      </p>
      <TokenWaitBanner workId={data.epic.id} />
      <header className="wi-head">
        <h1>
          {row.caseId && <span className="tc-id">{row.caseId}</span>} {title}
        </h1>
        <p className="muted wi-meta">
          <RepoChip fullName={data.repo.fullName} />
          {parentCard && <> · a test of {parentCard.title}</>}
          {" · "}
          <a href={data.epic.htmlUrl} target="_blank" rel="noreferrer">
            Open on GitHub
          </a>
        </p>
      </header>
      <div className="wi-body">
        <div className="wi-main">
          <section className="card tc-page" aria-labelledby="case">
            <h2 id="case">{verdict === "runnable" ? "Run this test" : verdict === "passed" ? "Passed" : verdict === "failed" ? "Failed" : verdict === "skipped" ? "Skipped" : "Not ready yet"}</h2>
            {verdict === "runnable" && <p className="muted">Run it on the environment below, then press Pass or Fail. A fail files the fix for you.</p>}
            {verdict === "pending" && <p className="muted">The code this test checks is not built yet. It becomes runnable when it is.</p>}
            {parentCard && planPath && planDoc.isError && <p className="muted">The test plan could not be read; the steps are on GitHub.</p>}
            {!parentCard && board.data && <p className="muted">The epic this test belongs to is not in the Work list, so its steps are on GitHub.</p>}
            <TestCase c={row} plan={plan} />
            {plan?.environment && (
              <>
                <h3>Before you start</h3>
                {plan.environment.notes.slice(0, 2).map((n, i) => (
                  <p key={i}>{plain(n)}</p>
                ))}
                {plan.environment.rows.length > 0 && (
                  <dl className="tc-env">
                    {plan.environment.rows.map(([k, v]) => (
                      <div key={k}>
                        <dt>{plain(k)}</dt>
                        <dd>{plain(v)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </>
            )}
            {parentCard && (
              <p>
                <Link to={`/work/${parentCard.epicId}`}>All the tests for {parentCard.title}</Link>
              </p>
            )}
          </section>
        </div>
        <aside className="wi-side">
          <section className="card">
            <h2>Ask the factory</h2>
            <p className="muted">About this test, from the plan and the conversation around it.</p>
            <QaPanel scope={{ kind: "epic", id: parentCard?.epicId ?? data.epic.id }} />
          </section>
        </aside>
      </div>
    </div>
  );
}

/** Test — the cases a person runs (redesign board 7). */
export function TestBoard({ data, cases }: { data: EpicWorkspace; cases: EpicWorkspace["tasks"] }) {
  const planPath = data.systemTests.plan?.path ?? null;
  const planDoc = useQuery({
    queryKey: ["artifact", data.epic.id, planPath],
    queryFn: () => api.get<ArtifactView>(`/api/epics/${data.epic.id}/artifact?path=${encodeURIComponent(planPath!)}`),
    enabled: planPath !== null,
    retry: false,
  });
  const plan: TestPlan | null = planDoc.data ? parseTestPlan(planDoc.data.markdown) : null;
  const [showPassed, setShowPassed] = useState(false);

  const byVerdict = { runnable: [] as CaseRow[], failed: [] as CaseRow[], pending: [] as CaseRow[], passed: [] as CaseRow[], skipped: [] as CaseRow[] };
  for (const c of cases) byVerdict[verdictOf(c)].push(c);
  const total = cases.length;
  const passed = byVerdict.passed.length;
  const skipped = byVerdict.skipped.length;
  const done = passed + skipped;
  const toRun = byVerdict.runnable.length;
  const failed = byVerdict.failed.length;
  const openCases = toRun + failed + byVerdict.pending.length;
  const retests = data.bugs.rows.filter((b) => b.open && b.state === "factory:bug-retest");
  // Cases that run on staging (FACTORY.md §4b) cannot run until the item has
  // passed gate GS: the staging release is what makes them runnable. Until
  // then the board has to say so, and offer the step that gets it there.
  const onStaging = ["factory:in-staging", "factory:deployed"].includes(data.epic.state ?? "");
  const needsStaging = data.systemTests.runOn === "staging" && !onStaging && byVerdict.pending.length > 0;
  const atGateGS = data.epic.state === "factory:epic-ready";
  const codeTasks = data.tasks.filter((t) => t.kind !== "test" && t.open);
  const toMerge = codeTasks.filter((t) => t.state === "factory:ready-to-ship").length;
  const toBuild = codeTasks.filter((t) => !["factory:ready-to-ship", "factory:on-epic", "factory:in-staging", "factory:deployed"].includes(t.state ?? "")).length;
  const skippable =
    openCases > 0 && ["factory:design-approved", "factory:epic-ready", "factory:in-staging"].includes(data.epic.state ?? "");

  return (
    <>
      {needsStaging && atGateGS && <StagingRelease data={data} />}
      {needsStaging && !atGateGS && (
        <section className="card" aria-labelledby="staging-first">
          <h2 id="staging-first">Staging first</h2>
          <p className="need">
            These tests run on staging, and the item is not there yet.{" "}
            {toBuild + toMerge > 0
              ? `${toBuild > 0 ? `${toBuild} task${toBuild === 1 ? " is" : "s are"} still to build` : ""}${toBuild > 0 && toMerge > 0 ? " and " : ""}${toMerge > 0 ? `${toMerge} task${toMerge === 1 ? " waits" : "s wait"} for a merge onto the item's branch` : ""}. The Build stage has the buttons.`
              : "The factory is assembling it; you are asked to release it to staging once it is."}
          </p>
          <p className="muted">Releasing to staging merges the item's branch onto staging and deploys it there. The tests become runnable then.</p>
        </section>
      )}
      <section className="card" aria-labelledby="cases">
        <div className="spread">
          <h2 id="cases">
            Test cases <span className="muted">{total > 0 ? `${passed} of ${total} passed${skipped > 0 ? ` · ${skipped} skipped` : ""}` : ""}</span>
          </h2>
          <span className="muted">
            {[failed > 0 && `${failed} failed`, toRun > 0 && `${toRun} to run`, byVerdict.pending.length > 0 && `${byVerdict.pending.length} not ready`]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        {toRun > 0 && (
          <p className="muted">Run each one on the environment below, then press Pass or Fail. A fail files the fix for you.</p>
        )}
        {total === 0 && <p className="muted">No test cases on this item yet. The Test Planner opens them once the plan is written.</p>}
        {[...byVerdict.runnable, ...byVerdict.failed].map((c) => (
          <TestCase key={c.id} c={c} plan={plan} />
        ))}
        {byVerdict.pending.map((c) => (
          <TestCase key={c.id} c={c} plan={plan} />
        ))}
        {done > 0 && (
          <div className="tc-passed">
            <button type="button" className="link" onClick={() => setShowPassed((v) => !v)}>
              {showPassed ? "Hide" : "Show"} the {done} {skipped > 0 && passed > 0 ? "passed and skipped" : skipped > 0 ? "skipped" : "passed"} test{done === 1 ? "" : "s"}
            </button>
            {showPassed && [...byVerdict.passed, ...byVerdict.skipped].map((c) => <TestCase key={c.id} c={c} plan={plan} />)}
          </div>
        )}
        {skippable && <SkipTests epicId={data.epic.id} count={openCases} />}
      </section>

      {retests.length > 0 && (
        <section className="card">
          <h2>Fixes to re-test ({retests.length})</h2>
          <p className="muted">Run what you did when you found it. A pass closes the report; a fail files another fix.</p>
          {retests.map((b) => (
            <div className="tc" key={b.id}>
              <div className="tc-head">
                <strong>{plainTitle(b.title)}</strong>
              </div>
              <TestVerdict caseId={b.id} label={plainTitle(b.title)} bug />
            </div>
          ))}
        </section>
      )}

      <section className="card">
        <h2>Before you start</h2>
        {plan?.environment ? (
          <>
            {plan.environment.notes.slice(0, 2).map((n, i) => (
              <p key={i}>{plain(n)}</p>
            ))}
            {plan.environment.rows.length > 0 && (
              <dl className="tc-env">
                {plan.environment.rows.map(([k, v]) => (
                  <div key={k}>
                    <dt>{plain(k)}</dt>
                    <dd>{plain(v)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </>
        ) : planPath && !planDoc.isError ? (
          <p className="muted">Reading the test plan…</p>
        ) : (
          <p className="muted">The plan does not say where to run these. Ask the factory below, or read the plan on GitHub.</p>
        )}
      </section>

      <section className="card">
        <h2>
          {toRun > 0 ? "Waiting on tests" : failed > 0 ? "Waiting on a fix" : needsStaging ? "Waiting for staging" : skipped > 0 ? "Tests done" : "All tests passed"}
        </h2>
        <p className="need">
          {toRun > 0
            ? `A tester needs to: run ${toRun === 1 ? "the remaining case" : `the ${toRun} remaining cases`}.`
            : failed > 0
              ? "The fix is being built. The failed case comes back here for a re-test once it lands."
              : needsStaging
                ? atGateGS
                  ? "You need to: release the item to staging, above. The tests run there."
                  : "The tests run on staging, once the item is released there."
                : "The release is the next decision."}
        </p>
        <p className="muted">
          {data.systemTests.runOn === "staging"
            ? "These tests run on staging. Their results go with the item to the production decision; they do not hold the staging release."
            : data.systemTests.mode === "gate"
              ? "When every case passes, the item goes to the release decision. A case that fails comes back here once its fix is built."
              : "These tests advise; they do not hold the release."}
        </p>
      </section>

      <section className="card">
        <h2>Found something else?</h2>
        <p className="muted">A problem outside these tests. The factory files the fix and brings it back for a re-test.</p>
        <ReportBug epicId={data.epic.id} report={data.bugs.report} hasBugs={data.bugs.rows.length > 0} />
      </section>
    </>
  );
}

/**
 * Skip the tests: close every open case as skipped so the release goes ahead
 * without them. The factory takes it as the comment `Skip tests` on the epic
 * (authorised against the staging approvers); bugs already raised stay open.
 */
function SkipTests({ epicId, count }: { epicId: string; count: number }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const skip = useMutation({
    mutationFn: () => api.post(`/api/issues/${epicId}/reply`, { body: "Skip tests" }),
    onSuccess: () => {
      setConfirming(false);
      void qc.invalidateQueries({ queryKey: ["epic", epicId] });
    },
  });
  const failure = skip.error instanceof ApiError ? skip.error.message : skip.isError ? "That did not go through. Try again." : null;
  return (
    <div className="tc-skip">
      {skip.isSuccess ? (
        <p className="muted">Skipping. The factory is closing the open cases as skipped.</p>
      ) : !confirming ? (
        <button type="button" className="link" onClick={() => setConfirming(true)}>
          Skip the tests
        </button>
      ) : (
        <div className="decision-actions">
          <span className="muted">
            Close {count === 1 ? "the open case" : `every open case (${count})`} as skipped. Bugs already raised stay open. The release goes ahead without these tests.
          </span>
          <button type="button" onClick={() => skip.mutate()} disabled={skip.isPending}>
            {skip.isPending ? "Posting…" : "Skip them"}
          </button>
          <button type="button" className="secondary" onClick={() => setConfirming(false)} disabled={skip.isPending}>
            Cancel
          </button>
        </div>
      )}
      {failure && <p className="decision-failure">{failure}</p>}
    </div>
  );
}

function TestCase({ c, plan }: { c: CaseRow; plan: TestPlan | null }) {
  const verdict = verdictOf(c);
  const id = caseIdOf(c.title, c.caseId);
  const planned: PlanCase | undefined = id && plan ? plan.cases.get(id) : undefined;
  const title = c.title.replace(/^test\([^)]*\):?\s*(?:ST|TC)-\d+\s*/i, "");
  const [open, setOpen] = useState(verdict === "runnable");
  const after = c.blockedBy.filter((d) => d.open);
  return (
    <article className={`tc ${verdict}`} aria-label={`${id ?? title}: ${title}`}>
      <div className="tc-head">
        {id && <span className="tc-id">{id}</span>}
        <span className="tc-title">{title}</span>
        <span className={`stage-chip ${verdict === "runnable" ? "decide" : verdict === "failed" ? "halt" : verdict === "passed" ? "done" : ""}`}>
          {verdict === "runnable" ? "Run it" : verdict === "failed" ? "Failed · fix being built" : verdict === "passed" ? "Passed" : verdict === "skipped" ? "Skipped · not run" : "Not ready"}
        </span>
      </div>
      {verdict === "pending" && after.length > 0 && (
        <p className="muted">
          After {namesOf(after)} {after.length === 1 ? "is" : "are"} built.
        </p>
      )}
      {planned && (planned.steps.length > 0 || planned.expected) && (
        <div className="tc-steps">
          <button type="button" className="link" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {open ? "Hide steps" : "Steps"}
          </button>
          {open && (
            <>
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
            </>
          )}
        </div>
      )}
      {!planned && verdict === "runnable" && (
        <p className="muted">
          The steps are in the plan on GitHub.{" "}
          <a href={c.htmlUrl} target="_blank" rel="noreferrer">
            Open the case
          </a>
          .
        </p>
      )}
      {verdict === "runnable" && <TestVerdict caseId={c.id} label={id ?? title} />}
    </article>
  );
}
