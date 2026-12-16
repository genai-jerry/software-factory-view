import {
  countResults,
  groupFailures,
  logExcerpts,
  readSimLogs,
  readSimReportFullZip,
  reportTested,
  type FailureGroup,
  type GhArtifact,
  type GhWorkflowRun,
  type SimLog,
  type SimReport,
  type SimRunCounts,
  type UserClient,
} from "@console/core";
import { issues, repos, simTestRuns } from "@console/db";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDeps, RequestCtx } from "./context.js";
import { caseIdOfTitle, caseTitle, epicNumberOfTitle, epicTitle } from "./routes/project-tests.js";
import type { SimRepo } from "./routes/sim-runs.js";

/**
 * The last simulated run that really tested something, for the Simulated
 * runs card on Environments and the conversation about its failures.
 *
 * Most runs of the scenario workflow test nothing: a run held while runs are
 * set to start by hand, or one whose commit another run already took (it
 * exits 3), or a deploy only queued (exit 4) ends "success" with no report.
 * So the run is chosen by its report, never by its conclusion: the newest
 * unexpired report artifact whose report.json has at least one scenario that
 * was not skipped. Runs started from the Tests page (a few scenarios, `only`)
 * belong to that page and are passed over here.
 *
 * A parsed report is kept by artifact id (an artifact never changes) with its
 * zip, for the logs, so a page load does not download 2.5 MB again.
 */

interface CachedRun {
  artifactId: number;
  report: SimReport;
  groups: FailureGroup[];
  zip: Buffer;
  logs?: SimLog[];
}

const CACHE_SIZE = 3;
const cache = new Map<number, CachedRun>();
/** Reports already read that tested nothing: never downloaded twice. */
const untested = new Set<number>();
/** How far back to look, and how many reports to download on one request at most. */
export const MAX_ARTIFACTS = 15;
export const MAX_DOWNLOADS = 4;

export function clearSimRunCache(): void {
  cache.clear();
  untested.clear();
}

function recall(id: number): CachedRun | undefined {
  const hit = cache.get(id);
  if (hit) {
    cache.delete(id);
    cache.set(id, hit);
  }
  return hit;
}

function remember(entry: CachedRun): void {
  cache.delete(entry.artifactId);
  cache.set(entry.artifactId, entry);
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
}

const split = (full: string) => {
  const i = full.indexOf("/");
  return [full.slice(0, i), full.slice(i + 1)] as const;
};

export interface FoundRun {
  found: { artifact: GhArtifact; entry: CachedRun } | null;
  /** Runs the Tests page started (a few scenarios): neither the last run nor runs that tested nothing. */
  partialRunIds: Set<number>;
  /** Whether any report artifact was there to look at. */
  anyReport: boolean;
}

/** Walk back through the run repo's reports until one shows scenarios that ran. */
export async function findLastRun(deps: AppDeps, gh: UserClient, sims: SimRepo[]): Promise<FoundRun> {
  const { runRepo, reportArtifact } = sims[0]!;
  const [owner, name] = split(runRepo);
  const partial = await deps.dbh.db
    .select({ ghRunId: simTestRuns.ghRunId })
    .from(simTestRuns)
    .where(and(eq(simTestRuns.runRepo, runRepo), isNotNull(simTestRuns.ghRunId)));
  const partialRunIds = new Set(partial.map((r) => Number(r.ghRunId)));
  const artifacts = (await gh.listArtifactsNamed(owner, name, reportArtifact, MAX_ARTIFACTS)).filter((a) => a.name === reportArtifact);
  let downloads = 0;
  for (const a of artifacts) {
    if (a.expired || untested.has(a.id)) continue;
    if (a.workflow_run && partialRunIds.has(a.workflow_run.id)) continue;
    const hit = recall(a.id);
    if (hit) return { found: { artifact: a, entry: hit }, partialRunIds, anyReport: true };
    if (downloads >= MAX_DOWNLOADS) break;
    downloads++;
    const zip = await gh.downloadArtifact(owner, name, a.id);
    const report = readSimReportFullZip(zip);
    if (!report || !reportTested(report)) {
      if (untested.size > 1_000) untested.clear();
      untested.add(a.id);
      continue;
    }
    const entry: CachedRun = { artifactId: a.id, report, groups: groupFailures(report.scenarios), zip };
    remember(entry);
    return { found: { artifact: a, entry }, partialRunIds, anyReport: true };
  }
  return { found: null, partialRunIds, anyReport: artifacts.length > 0 };
}

/** The six services' logs of a cached run, read once. */
export function runLogs(entry: CachedRun): SimLog[] {
  entry.logs ??= readSimLogs(entry.zip);
  return entry.logs;
}

/* ------------------------------------ the view ------------------------------------ */

export interface SimCaseRef {
  /** The case issue, when Compass holds it. */
  id: string | null;
  title: string;
  epicId: string | null;
  epicTitle: string | null;
  repo: string;
}

export interface SimFailureScenario {
  name: string;
  result: string;
  failures: string[];
  cases: SimCaseRef[];
  /** The scenario file, in the case's repository. */
  scenarioPath: string | null;
}

export interface SimFailureGroupDto {
  key: string;
  cause: string;
  example: string;
  count: number;
  scenarios: SimFailureScenario[];
}

export interface SimLastRunView {
  runRepo: string;
  run: {
    id: number;
    url: string;
    startedAt: string | null;
    finishedAt: string | null;
    conclusion: string | null;
    event: string | null;
    artifactId: number;
    /** The API the scenarios ran against, as the runner names it. */
    api: string | null;
    /** The commit each service's staging status says this run tested. */
    tested: Array<{ repo: string; sha: string }>;
  } | null;
  counts: SimRunCounts | null;
  groups: SimFailureGroupDto[];
  /** Runs after the one shown (or recent runs, when none is shown) that tested nothing: held or batched. */
  laterUntested: number;
  inProgress: { startedAt: string; url: string } | null;
  /** Why no run is shown. */
  reason: string | null;
}

/** `genai-jerry/beacon-api#1130 ST-13` -> its parts; null for anything else. */
export function parseCover(cover: string): { repo: string; epic: number; caseId: string } | null {
  const m = /^([\w.-]+\/[\w.-]+)#(\d+) (ST-\d+)$/i.exec(cover.trim());
  return m ? { repo: m[1]!, epic: Number(m[2]), caseId: m[3]!.toUpperCase() } : null;
}

/** The cases the scenarios cover, by `repo#epic ST-n`, as Compass holds them (titles, not numbers). */
async function resolveCovers(deps: AppDeps, ctx: RequestCtx, covers: string[]): Promise<Map<string, SimCaseRef>> {
  const out = new Map<string, SimCaseRef>();
  const parsed = [...new Set(covers)].map((c) => ({ c, p: parseCover(c) })).filter((x) => x.p);
  const names = [...new Set(parsed.map((x) => x.p!.repo))];
  if (names.length === 0) return out;
  const db = deps.dbh.db;
  const repoRows = await db.select({ id: repos.id, fullName: repos.fullName }).from(repos).where(and(inArray(repos.fullName, names), inArray(repos.orgId, ctx.orgIds)));
  if (repoRows.length === 0) return out;
  const nameOf = new Map(repoRows.map((r) => [r.id, r.fullName]));
  const parent = alias(issues, "parent");
  const rows = await db
    .select({ id: issues.id, title: issues.title, repoId: issues.repoId, epicId: parent.id, epicTitle: parent.title })
    .from(issues)
    .leftJoin(parent, eq(parent.id, issues.parentIssueId))
    .where(and(inArray(issues.repoId, repoRows.map((r) => r.id)), eq(issues.kind, "test")));
  for (const r of rows) {
    const epic = epicNumberOfTitle(r.title);
    const caseId = caseIdOfTitle(r.title);
    if (epic === null || !caseId) continue;
    const repo = nameOf.get(r.repoId) ?? "";
    out.set(`${repo.toLowerCase()}#${epic} ${caseId}`, {
      id: r.id,
      title: caseTitle(r.title),
      epicId: r.epicId ?? null,
      epicTitle: r.epicTitle ? epicTitle(r.epicTitle) : null,
      repo,
    });
  }
  return out;
}

const MAX_LINES = 6;
const MAX_LINE = 500;

export async function lastRunView(deps: AppDeps, ctx: RequestCtx, gh: UserClient, sims: SimRepo[], got: FoundRun): Promise<SimLastRunView> {
  const { runRepo, workflow } = sims[0]!;
  const [owner, name] = split(runRepo);
  const runs: GhWorkflowRun[] = await gh.listWorkflowFileRuns(owner, name, workflow, 30).catch(() => []);
  const live = runs.find((r) => r.status !== "completed");
  const inProgress = live ? { startedAt: live.run_started_at ?? live.created_at, url: live.html_url } : null;
  const countable = (r: GhWorkflowRun) => r.status === "completed" && !got.partialRunIds.has(r.id);
  if (!got.found) {
    return {
      runRepo,
      run: null,
      counts: null,
      groups: [],
      laterUntested: runs.filter(countable).length,
      inProgress,
      reason: got.anyReport
        ? "None of the recent runs tested anything: they were held or batched into another run, or their reports have expired. Press Run now to test."
        : "No run has left a report yet, or the reports have expired. Press Run now to test.",
    };
  }
  const { artifact, entry } = got.found;
  const runId = artifact.workflow_run?.id ?? 0;
  const run = runs.find((r) => r.id === runId) ?? (runId ? await gh.getWorkflowRun(owner, name, runId).catch(() => null) : null);
  const createdAt = Date.parse(run?.created_at ?? artifact.created_at ?? "");
  const laterUntested = Number.isFinite(createdAt) ? runs.filter((r) => countable(r) && r.id !== runId && Date.parse(r.created_at) > createdAt).length : 0;

  // The commit each service's staging status says this run reported on.
  const tested: Array<{ repo: string; sha: string }> = [];
  await Promise.all(
    sims
      .filter((s) => s.statusContext)
      .map(async (s) => {
        const [o, n] = split(s.fullName);
        const st = await gh.getCommitStatus(o, n, s.stagingBranch, s.statusContext!).catch(() => null);
        if (st?.target_url && st.target_url.includes(`/runs/${runId}`)) tested.push({ repo: s.fullName, sha: st.sha });
      }),
  );

  const cases = await resolveCovers(deps, ctx, entry.groups.flatMap((g) => g.scenarios.flatMap((s) => s.covers)));
  const packOf = new Map(sims.map((s) => [s.fullName.toLowerCase(), s.pack]));
  const groups: SimFailureGroupDto[] = entry.groups.map((g) => ({
    key: g.key,
    cause: g.cause,
    example: g.example.slice(0, MAX_LINE),
    count: g.scenarios.length,
    scenarios: g.scenarios.map((s) => {
      const refs = s.covers.map((c) => {
        const p = parseCover(c);
        const hit = p ? cases.get(`${p.repo.toLowerCase()}#${p.epic} ${p.caseId}`) : undefined;
        return hit ?? { id: null, title: "A case Compass has not read yet", epicId: null, epicTitle: null, repo: p?.repo ?? "" };
      });
      const home = parseCover(s.covers[0] ?? "")?.repo.toLowerCase();
      const pack = home ? packOf.get(home) : undefined;
      return {
        name: s.name,
        result: s.result,
        failures: s.failures.slice(0, MAX_LINES).map((f) => f.slice(0, MAX_LINE)),
        cases: refs,
        scenarioPath: pack ? `${pack}/${s.name}.json` : null,
      };
    }),
  }));
  return {
    runRepo,
    run: {
      id: runId,
      url: run?.html_url ?? `https://github.com/${runRepo}/actions/runs/${runId}`,
      startedAt: entry.report.startedAt ?? run?.run_started_at ?? run?.created_at ?? null,
      finishedAt: entry.report.finishedAt,
      conclusion: run?.conclusion ?? null,
      event: run?.event ?? null,
      artifactId: artifact.id,
      api: entry.report.api,
      tested: tested.sort((a, b) => a.repo.localeCompare(b.repo)),
    },
    counts: countResults(entry.report.scenarios),
    groups,
    laterUntested,
    inProgress,
    reason: null,
  };
}

/* ------------------------------ the conversation's context ------------------------------ */

/** Caps for what a conversation is told: the orchestrator keeps 60,000 characters of context, the transcript included. */
export const CONTEXT_CAPS = { scenarios: 14_000, focusLogs: 12_000, otherLogs: 6_000, perOtherGroup: 2_000, general: 3_000 };

const caseWords = (s: SimFailureScenario) =>
  s.cases.length
    ? s.cases.map((c) => (c.epicTitle ? `"${c.title}" of the change "${c.epicTitle}"` : `"${c.title}"`)).join("; ")
    : "no case named";

/** The log lines for the groups of a cached run: the group asked about gets the larger share. */
export function excerptsFor(entry: CachedRun, focus: string | null): { general: string; byGroup: Map<string, string> } {
  const logs = runLogs(entry);
  const focused = focus ? entry.groups.filter((g) => g.key === focus) : [];
  const rest = entry.groups.filter((g) => g.key !== focus);
  const a = focused.length
    ? logExcerpts(logs, focused, { perGroup: CONTEXT_CAPS.focusLogs, total: CONTEXT_CAPS.focusLogs, general: 0 })
    : { general: "", byGroup: new Map<string, string>() };
  const b = logExcerpts(logs, rest, {
    perGroup: focus ? CONTEXT_CAPS.perOtherGroup : CONTEXT_CAPS.perOtherGroup * 2,
    total: (focus ? CONTEXT_CAPS.otherLogs : CONTEXT_CAPS.otherLogs + CONTEXT_CAPS.focusLogs) + CONTEXT_CAPS.general,
    general: CONTEXT_CAPS.general,
  });
  return { general: b.general, byGroup: new Map([...a.byGroup, ...b.byGroup]) };
}

/**
 * What a conversation about a run is told: the run, its failures by cause
 * (every scenario of the cause asked about; a few of each other), and the log
 * lines for each cause.
 */
export function simRunContext(view: SimLastRunView, logs: { general: string; byGroup: Map<string, string> }, focus: string | null): string {
  const run = view.run!;
  const c = view.counts!;
  const head = [
    `The simulated run: ${view.runRepo}, ${run.url}, started ${run.startedAt ?? "at an unknown time"}${run.finishedAt ? `, finished ${run.finishedAt}` : ""}.`,
    `It ran against ${run.api ?? "the simulated stack's API"}${run.tested.length ? `, testing ${run.tested.map((t) => `${t.repo} at ${t.sha.slice(0, 12)}`).join(", ")}` : ""}.`,
    `${c.passed} of ${c.total} scenarios passed, ${c.failed} failed${c.other ? `, ${c.other} ended otherwise` : ""}. The failures fall into ${view.groups.length} causes, grouped by the wording of their failure lines (a guess: two causes may share a root, and one may hide two).`,
  ];
  const focused = focus ? view.groups.find((g) => g.key === focus) : undefined;
  if (focused) head.push(`The person asked about one cause: "${focused.cause}" (${focused.count} scenarios). Start there.`);
  let scenariosLeft = CONTEXT_CAPS.scenarios;
  const parts: string[] = [head.join(" ")];
  const ordered = focused ? [focused, ...view.groups.filter((g) => g !== focused)] : view.groups;
  ordered.forEach((g, i) => {
    const lines = [`### Cause ${i + 1}: ${g.cause} (${g.count} scenario${g.count === 1 ? "" : "s"})`, `Example: ${g.example}`];
    const show = g === focused || !focused ? g.scenarios : g.scenarios.slice(0, 3);
    for (const s of show) {
      const line = `- ${s.name}${s.scenarioPath ? ` (${s.scenarioPath})` : ""}, covers ${caseWords(s)}: ${s.failures.slice(0, 3).map((f) => f.slice(0, 240)).join(" | ")}`;
      if (line.length > scenariosLeft) {
        lines.push(`- … ${g.scenarios.length - show.indexOf(s)} more not listed`);
        break;
      }
      scenariosLeft -= line.length;
      lines.push(line);
    }
    if (show.length < g.scenarios.length && scenariosLeft > 0) lines.push(`- and ${g.scenarios.length - show.length} more`);
    const log = logs.byGroup.get(g.key);
    lines.push(log ? `Log lines for this cause:\n\`\`\`\n${log.trimEnd()}\n\`\`\`` : "No log line names this cause.");
    parts.push(lines.join("\n"));
  });
  if (logs.general) parts.push(`Other errors in the logs, most repeated first:\n\`\`\`\n${logs.general.trimEnd()}\n\`\`\``);
  parts.push("The logs are the tail of each service's log (beacon-api, beacon-worker, beacon-worker-slow, beacon-beat, connectors, call-sim): early lines of a long run may be gone.");
  return parts.join("\n\n");
}

/** The run a conversation is opened on, with its cached report: null when none tested anything. */
export async function runForConversation(
  deps: AppDeps,
  ctx: RequestCtx,
  gh: UserClient,
  sims: SimRepo[],
): Promise<{ view: SimLastRunView; entry: CachedRun } | null> {
  const got = await findLastRun(deps, gh, sims);
  if (!got.found) return null;
  return { view: await lastRunView(deps, ctx, gh, sims, got), entry: got.found.entry };
}
