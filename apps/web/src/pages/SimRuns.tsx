import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api.js";
import { agoText } from "../components/RecentRuns.js";
import { RepoChip } from "../components/RepoChip.js";
import { useFocus } from "../lib/filter.js";
import type { SimFailureGroup, SimLastRun, SimRun, SimRunsView } from "../types.js";

/**
 * Simulated runs: whether a deploy to staging starts a scenario run, a way to
 * start one by hand, and what the latest run said. The switch is the run
 * repo's SIM_SCENARIOS variable, so it is one control per run repo, covering
 * every service that deploys to that sim.
 */

type Mode = "automatic" | "manual";

/** The latest run's status in a few words: "Running", "Passed", "2 of 37 failed". */
export function simLatestWords(latest: SimRun["latest"]): string | null {
  if (!latest) return null;
  const d = latest.description ?? "";
  switch (latest.state) {
    case "pending":
      return /^waits/i.test(d) ? "Waiting for the next run" : "Running";
    case "success":
      return "Passed";
    case "failure": {
      const m = /^(\d+) of (\d+) scenarios? failed/i.exec(d);
      return m ? `${m[1]} of ${m[2]} failed` : "Failed";
    }
    case "error":
      return "Could not start";
    default:
      return latest.state;
  }
}

const HINT: Record<Mode, string> = {
  automatic: "Every deploy to staging starts a run (merges close together share one).",
  manual: "Deploys wait. Press Run now to test everything waiting.",
};

/** The sims, one group per run repo, in the order their first repo came. */
function byRunRepo(sims: SimRun[]): Array<{ runRepo: string; sims: SimRun[] }> {
  const groups = new Map<string, SimRun[]>();
  for (const s of sims) groups.set(s.runRepo, [...(groups.get(s.runRepo) ?? []), s]);
  return [...groups].map(([runRepo, list]) => ({ runRepo, sims: list }));
}

/**
 * `standalone` when the board has no staging column to sit in: it then
 * brings its own card.
 */
export function SimRunsPanel({ standalone }: { standalone?: boolean }) {
  const focus = useFocus();
  const q = useQuery({
    queryKey: ["sim-runs", focus.key],
    queryFn: () => api.get<SimRunsView>(`/api/sim-runs${focus.qs}`),
    refetchInterval: 30_000,
  });
  const sims = Array.isArray(q.data?.sims) ? q.data.sims : [];
  if (sims.length === 0) return null;
  const controls = byRunRepo(sims).map((g) => <SimRunControl key={g.runRepo} runRepo={g.runRepo} sims={g.sims} />);
  return standalone ? (
    <section className="card env-sim-card" aria-label="Simulated runs">
      {controls}
    </section>
  ) : (
    <>{controls}</>
  );
}

function SimRunControl({ runRepo, sims }: { runRepo: string; sims: SimRun[] }) {
  const qc = useQueryClient();
  const mode = sims[0]!.mode;
  const reason = sims[0]!.reason;
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const setMode = useMutation({
    mutationFn: (next: Mode) => api.post<{ mode: Mode }>("/api/sim-runs/mode", { runRepo, mode: next }),
    onMutate: () => {
      setError(null);
      setStarted(false);
    },
    onError: (e: Error) => setError(e.message),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sim-runs"] }),
  });
  const runNow = useMutation({
    mutationFn: () => api.post("/api/sim-runs/run", { runRepo }),
    onMutate: () => {
      setError(null);
      setStarted(false);
    },
    onError: (e: Error) => setError(e.message),
    onSuccess: () => {
      setStarted(true);
      void qc.invalidateQueries({ queryKey: ["sim-runs"] });
      void qc.invalidateQueries({ queryKey: ["sim-last-run", runRepo] });
    },
  });
  const saving = setMode.isPending || runNow.isPending;
  // While a switch is saving, show where it is going.
  const shown: Mode | null = setMode.isPending ? (setMode.variables ?? mode) : mode;
  const name = `sim-mode-${runRepo}`;
  const services = sims.map((s) => s.repo.split("/").pop()).join(", ");

  return (
    <section className="sim-runs" aria-label={`Simulated runs in ${runRepo}`}>
      <span className="env-kind">
        SIMULATED RUNS
        <RepoChip fullName={runRepo} title={`The runs happen in ${runRepo}`} />
      </span>
      <div className="sim-mode" role="radiogroup" aria-label="When simulated runs start">
        {(["automatic", "manual"] as const).map((m) => (
          <label key={m} className={shown === m ? "on" : ""}>
            <input
              type="radio"
              name={name}
              checked={shown === m}
              disabled={saving}
              onChange={() => setMode.mutate(m)}
            />{" "}
            {m === "automatic" ? "Automatic" : "By hand"}
          </label>
        ))}
      </div>
      {shown && <span className="env-sub">{HINT[shown]}</span>}
      {mode === null && reason && <span className="sim-reason">{reason}</span>}
      <span className="env-sub">
        Applies to the whole sim in {runRepo}: every repo that deploys to it ({services}).
      </span>
      <ul className="sim-latest" aria-label="Latest simulated runs">
        {sims.map((s) => {
          const words = simLatestWords(s.latest);
          return (
            <li key={s.repo} className={`sim-state-${s.latest?.state ?? "none"}`} title={s.latest?.description ?? undefined}>
              <span className="sim-latest-repo">{s.repo.split("/").pop()} staging:</span>{" "}
              {!words ? (
                <span className="muted">no run yet</span>
              ) : s.latest?.url ? (
                <a href={s.latest.url} target="_blank" rel="noreferrer">
                  {words}
                </a>
              ) : (
                words
              )}
            </li>
          );
        })}
      </ul>
      <LastRun runRepo={runRepo} />
      <div className="sim-actions">
        <button type="button" disabled={saving} onClick={() => runNow.mutate()}>
          {runNow.isPending ? "Starting…" : "Run now"}
        </button>
        {setMode.isPending && <span className="env-sub">Saving…</span>}
        {started && <span className="env-sub">Started. The result shows here when the run reports it.</span>}
      </div>
      {error && (
        <p className="banner error sim-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** How many causes, and how many scenarios of one cause, show before "Show more". */
const CAUSES_STEP = 5;
const SCENARIOS_STEP = 8;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What came after the run shown, in words: runs that tested nothing, and one running now. */
export function simAfterWords(view: Pick<SimLastRun, "run" | "laterUntested" | "inProgress">, now = Date.now()): string[] {
  const out: string[] = [];
  if (view.laterUntested > 0) {
    out.push(
      view.run
        ? `${plural(view.laterUntested, "later run")} tested nothing (held or batched).`
        : `The last ${plural(view.laterUntested, "run")} tested nothing (held or batched).`,
    );
  }
  if (view.inProgress) out.push(`A run is in progress, started ${agoText(view.inProgress.startedAt, now)}.`);
  return out;
}

/**
 * The last run that tested something: when, how it went, which version, and
 * its failures by cause — each one a way into a conversation about it.
 */
export function LastRun({ runRepo }: { runRepo: string }) {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["sim-last-run", runRepo],
    queryFn: () => api.get<SimLastRun>(`/api/sim-runs/last-run?runRepo=${encodeURIComponent(runRepo)}`),
    refetchInterval: 60_000,
    retry: false,
  });
  const [shown, setShown] = useState(CAUSES_STEP);
  const ask = useMutation({
    mutationFn: (group: string | null) =>
      api.post<{ id: string }>("/api/shape", { kind: "sim-run", runRepo, artifactId: q.data?.run?.artifactId, ...(group ? { group } : {}) }),
    onSuccess: (r) => navigate(`/sim-run/${r.id}`),
  });
  if (q.isLoading) return <p className="env-sub">Reading the last run…</p>;
  if (q.isError) return <p className="env-sub">Could not read the last run: {(q.error as Error).message}</p>;
  const view = q.data;
  if (!view) return null;
  const after = simAfterWords(view);
  const afterLine = after.length > 0 && (
    <p className="env-sub sim-after">
      {after.join(" ")}
      {view.inProgress && (
        <>
          {" "}
          <a href={view.inProgress.url} target="_blank" rel="noreferrer">
            Open it
          </a>
        </>
      )}
    </p>
  );
  if (!view.run || !view.counts) {
    return (
      <section className="sim-last" aria-label="Last run">
        <p className="env-sub">{view.reason ?? "No run has tested anything yet."}</p>
        {afterLine}
      </section>
    );
  }
  const { run, counts } = view;
  const tested = run.tested.length
    ? `Tested ${run.tested.map((t) => `${t.repo.split("/").pop()} at ${t.sha.slice(0, 7)}`).join(", ")}`
    : run.api
      ? `Ran against ${run.api}`
      : null;
  return (
    <section className="sim-last" aria-label="Last run">
      <p className="sim-last-head">
        <a href={run.url} target="_blank" rel="noreferrer">
          Last run
        </a>
        {run.startedAt && <> · {agoText(run.startedAt)}</>}
        {" · "}
        <span className="sim-pass">{counts.passed} passed</span>
        {" · "}
        <span className={counts.failed > 0 ? "sim-fail" : undefined}>{counts.failed} failed</span>
        {counts.other > 0 && <> · {counts.other} other</>}
      </p>
      {tested && <p className="env-sub">{tested}</p>}
      {afterLine}
      {view.groups.length > 0 && (
        <>
          <p className="env-sub">
            {plural(counts.failed + counts.other, "failure")} in {plural(view.groups.length, "cause")}, biggest first:
          </p>
          <ul className="sim-causes" aria-label="Failures by cause">
            {view.groups.slice(0, shown).map((g) => (
              <Cause key={g.key} group={g} asking={ask.isPending} onAsk={() => ask.mutate(g.key)} />
            ))}
          </ul>
          {view.groups.length > shown && (
            <button type="button" className="link-button" onClick={() => setShown((n) => n + CAUSES_STEP * 2)}>
              Show {plural(Math.min(view.groups.length - shown, CAUSES_STEP * 2), "more cause")}
            </button>
          )}
          <div className="sim-actions">
            <button type="button" className="primary" disabled={ask.isPending} onClick={() => ask.mutate(null)}>
              {ask.isPending ? "Opening…" : "Analyse with the Factory"}
            </button>
            <span className="env-sub">Talk through what failed, what it means for users, and plan the fixes.</span>
          </div>
        </>
      )}
      {ask.isError && (
        <p className="banner error sim-error" role="alert">
          {(ask.error as Error).message}
        </p>
      )}
    </section>
  );
}

function Cause({ group, asking, onAsk }: { group: SimFailureGroup; asking: boolean; onAsk: () => void }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const scenarios = all ? group.scenarios : group.scenarios.slice(0, SCENARIOS_STEP);
  return (
    <li className="sim-cause">
      <div className="sim-cause-row">
        <button
          type="button"
          className="sim-cause-toggle"
          aria-expanded={open}
          aria-label={`${group.count} ${group.count === 1 ? "scenario" : "scenarios"}: ${group.cause}`}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="sim-cause-count">{group.count}</span>
          <span className="sim-cause-text">{group.cause}</span>
        </button>
        <button type="button" className="link-button sim-ask" disabled={asking} onClick={onAsk}>
          Ask about this
        </button>
      </div>
      {open && (
        <ul className="sim-scenarios">
          {scenarios.map((s) => (
            <li key={s.name}>
              <code>{s.name}</code>
              {s.cases.map((c, i) => (
                <span key={i} className="sim-case">
                  {" · "}
                  {c.id ? <Link to={`/tests/${c.id}`}>{c.title}</Link> : <span className="muted">{c.title}</span>}
                  {c.epicTitle && <span className="muted"> ({c.epicTitle})</span>}
                </span>
              ))}
              {s.failures.length > 0 && (
                <ul className="sim-failure-lines">
                  {s.failures.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
          {!all && group.scenarios.length > SCENARIOS_STEP && (
            <li>
              <button type="button" className="link-button" onClick={() => setAll(true)}>
                Show all {group.scenarios.length}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
