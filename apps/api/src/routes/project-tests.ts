import {
  caseExecution,
  GitHubHttpError,
  isScenarioName,
  latestSimulatedVerdict,
  parseSimulateDetails,
  readSimReportZip,
  scenarioNameFor,
  TESTING_POLICY_PATH,
  type CaseExecution,
  type SimulatedVerdict,
  type SimulateDetails,
  type UserClient,
} from "@console/core";
import { changeArtifacts, changes, comments, issues, projects, repos, simTestRuns, type SimTestResult } from "@console/db";
import { and, desc, eq, inArray, like } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance, FastifyReply } from "fastify";
import { canWrite, orgRole, requireAuth, userClient, type AppDeps, type RequestCtx } from "../context.js";
import { githubMessage } from "../gh-write.js";
import { renderMarkdown } from "../render.js";
import { SignInRequiredError } from "../user-token.js";

/**
 * Compass → Tests: every system test case (FACTORY.md §4b) across a project's
 * repositories, grouped by the epic it tests; one case with its scenario and
 * history; and simulated runs of one case or a group, started here.
 *
 * The cases are the `test(<epic>): ST-<n>` sub-issues the projection already
 * holds. Only where a repo has a simulated environment (a `simulate` block in
 * `.github/factory-testing.json`) is GitHub read: for the block, and for a
 * case's scenario file.
 *
 * A run is the run repo's scenario workflow started by hand with `only` set to
 * the scenarios' names, as the acting user — the same identity as Run now on
 * the Environments page. Such a run reports on no commit, so its result is
 * read back here from the run's report artifact.
 */

export type CaseStatus = "passed" | "failed" | "skipped" | "ready" | "waiting";

/** The same buckets the epic's Tests tab draws. */
export function caseStatus(state: string | null, open: boolean): CaseStatus {
  if (state === "factory:test-skipped") return "skipped";
  if (state === "factory:test-failed") return "failed";
  if (state === "factory:test-passed" || !open) return "passed";
  if (state === "factory:manual-test") return "ready";
  return "waiting";
}

/** `test(9): ST-4 Renewal fires` -> `ST-4`. */
export function caseIdOfTitle(title: string): string | null {
  return /^test\(\d+\):\s*(ST-\d+)/i.exec(title)?.[1]?.toUpperCase() ?? null;
}

/** `test(9): ST-4 Renewal fires` -> 9: the epic the scenario file is named after. */
export function epicNumberOfTitle(title: string): number | null {
  const m = /^test\((\d+)\)/i.exec(title);
  return m ? Number(m[1]) : null;
}

/** The words of a case's title, without the `test(<epic>): ST-<n>` prefix. */
export function caseTitle(title: string): string {
  return title.replace(/^test\([^)]*\):?\s*(?:ST|TC)-\d+\s*[:.—–-]?\s*/i, "").trim() || title;
}

/**
 * An epic's title without its factory prefix (`feat(9): …`), as the rest of
 * Compass shows it, and without the quotes or stray punctuation an idea's
 * title can carry around it (`"Automatic detection of spammed lines`).
 */
export function epicTitle(title: string): string {
  const words = title
    .replace(/^[a-z]+\(\d+\):\s*/i, "")
    .trim()
    .replace(/^[\s"'`“”‘’«»:;,.\-–—]+/, "")
    .replace(/[\s"'`“”‘’«»:;,\-–—]+$/, "")
    .trim();
  return words || title.trim() || title;
}

export interface TestCaseDto {
  id: string;
  title: string;
  caseId: string | null;
  status: CaseStatus;
  open: boolean;
  state: string | null;
  execution: CaseExecution | null;
  simulated: SimulatedVerdict | null;
  repo: string;
  htmlUrl: string;
  epicId: string | null;
  /** The scenario's name (`1130-st-27`) when the case runs in a simulated environment; else null. */
  scenario: string | null;
  /** The scenario file in the case's repo. */
  scenarioPath: string | null;
  /** Can be started from here: a simulated case in a repo whose environment names a run repo. */
  runnable: boolean;
  /** When the case last changed on GitHub (ISO). */
  updatedAt: string;
}

/**
 * A case as the list needs it: no GitHub link, label, plan id, scenario path
 * or failing steps — the single-test endpoint carries those. Keeps a large
 * project's list (hundreds of cases) light.
 */
export type TestCaseListRow = Omit<TestCaseDto, "htmlUrl" | "state" | "caseId" | "scenarioPath" | "simulated"> & {
  simulated: Omit<SimulatedVerdict, "failures" | "sha"> | null;
};

export function listRow(c: TestCaseDto): TestCaseListRow {
  const { htmlUrl: _h, state: _s, caseId: _c, scenarioPath: _p, simulated, ...rest } = c;
  return { ...rest, simulated: simulated ? { run: simulated.run, runUrl: simulated.runUrl, result: simulated.result } : null };
}

export interface SimRepoDetails extends SimulateDetails {
  repo: string;
}

export interface ProjectTests {
  project: { id: string; name: string; orgId: string };
  repos: Array<{ id: string; fullName: string; stagingBranch: string | null; defaultBranch: string; sim: SimulateDetails | null }>;
  epics: Array<{
    id: string | null;
    title: string;
    repo: string;
    htmlUrl: string | null;
    open: boolean;
    plan: { path: string; merged: boolean } | null;
    cases: TestCaseDto[];
  }>;
  simError: string | null;
}

const split = (full: string) => {
  const i = full.indexOf("/");
  return [full.slice(0, i), full.slice(i + 1)] as const;
};

/** The `simulate` block of each repo that has one; a repo GitHub will not show has none. */
async function simDetails(
  gh: UserClient | null,
  rows: Array<{ fullName: string; systemTests: boolean | null; stagingBranch: string | null; defaultBranch: string }>,
): Promise<{ byRepo: Map<string, SimulateDetails>; scenarios: Map<string, Set<string>>; error: string | null }> {
  const byRepo = new Map<string, SimulateDetails>();
  // The scenario names in each repo's pack (staging and the default branch together). A case
  // is simulated when its scenario file is there: the case issue itself rarely says so.
  const scenarios = new Map<string, Set<string>>();
  if (!gh) return { byRepo, scenarios, error: null };
  let error: string | null = null;
  await Promise.all(
    rows
      .filter((r) => r.systemTests !== false)
      .map(async (r) => {
        const [owner, name] = split(r.fullName);
        try {
          const file = await gh.getFileAtRef(owner, name, TESTING_POLICY_PATH);
          const sim = file ? parseSimulateDetails(JSON.parse(file.content)) : null;
          if (sim) {
            byRepo.set(r.fullName, sim);
            const refs = [...new Set([r.stagingBranch, r.defaultBranch].filter((x): x is string => Boolean(x)))];
            const lists = await Promise.all(refs.map((ref) => gh.listDirAtRef(owner, name, sim.pack, ref).catch(() => null)));
            const names = new Set<string>();
            for (const l of lists) for (const f of l ?? []) if (f.endsWith(".json")) names.add(f.slice(0, -".json".length));
            scenarios.set(r.fullName, names);
          }
        } catch (err) {
          if (err instanceof SignInRequiredError) error = err.message;
          // Unreadable or unparseable: no simulated environment to offer for it.
        }
      }),
  );
  return { byRepo, scenarios, error };
}

/**
 * Every case of a project, by epic. `gh` reads the repos' simulated
 * environments; without it (the chat's grounding) no case is runnable.
 */
export async function loadProjectTests(deps: AppDeps, ctx: RequestCtx, projectId: string, gh: UserClient | null): Promise<ProjectTests | null> {
  const { db } = deps.dbh;
  const project = (await db.select().from(projects).where(and(eq(projects.id, projectId), inArray(projects.orgId, ctx.orgIds))).limit(1))[0];
  if (!project) return null;
  const repoRows = await db
    .select({ id: repos.id, fullName: repos.fullName, stagingBranch: repos.stagingBranch, defaultBranch: repos.defaultBranch, systemTests: repos.systemTests })
    .from(repos)
    .where(and(eq(repos.projectId, project.id), inArray(repos.orgId, ctx.orgIds)))
    .orderBy(repos.fullName);
  const sims = await simDetails(gh, repoRows);
  const out: ProjectTests = {
    project: { id: project.id, name: project.name, orgId: project.orgId },
    repos: repoRows.map((r) => ({ id: r.id, fullName: r.fullName, stagingBranch: r.stagingBranch, defaultBranch: r.defaultBranch, sim: sims.byRepo.get(r.fullName) ?? null })),
    epics: [],
    simError: sims.error,
  };
  if (repoRows.length === 0) return out;
  const repoName = new Map(repoRows.map((r) => [r.id, r.fullName]));

  const parent = alias(issues, "parent");
  const rows = await db
    .select({ c: issues, epic: { id: parent.id, title: parent.title, htmlUrl: parent.htmlUrl, state: parent.state } })
    .from(issues)
    .leftJoin(parent, eq(parent.id, issues.parentIssueId))
    .where(and(inArray(issues.repoId, repoRows.map((r) => r.id)), eq(issues.kind, "test")))
    .orderBy(issues.number);
  if (rows.length === 0) return out;

  // The newest simulated verdict on each case (comments carrying `<!-- sim-run: … -->`).
  const simComments = await db
    .select({ issueId: comments.issueId, body: comments.body })
    .from(comments)
    .where(and(inArray(comments.issueId, rows.map((r) => r.c.id)), like(comments.body, "%<!-- sim-run:%")))
    .orderBy(comments.ghCreatedAt);
  const simBodies = new Map<string, string[]>();
  for (const c of simComments) simBodies.set(c.issueId, [...(simBodies.get(c.issueId) ?? []), c.body]);

  // Each epic's test plan, where the change folder holds one.
  const epicIds = [...new Set(rows.map((r) => r.epic?.id).filter((x): x is string => Boolean(x)))];
  const plans = new Map<string, { path: string; merged: boolean }>();
  if (epicIds.length > 0) {
    const planRows = await db
      .select({ epicId: changes.epicIssueId, path: changeArtifacts.path, mergedSha: changeArtifacts.mergedSha })
      .from(changeArtifacts)
      .innerJoin(changes, eq(changes.id, changeArtifacts.changeId))
      .where(and(inArray(changes.epicIssueId, epicIds), eq(changeArtifacts.kind, "test-plan")));
    for (const p of planRows) plans.set(p.epicId, { path: p.path, merged: Boolean(p.mergedSha) });
  }

  const groups = new Map<string, ProjectTests["epics"][number]>();
  for (const { c, epic } of rows) {
    const repo = repoName.get(c.repoId) ?? "";
    const key = epic?.id ?? `none:${repo}`;
    if (!groups.has(key)) {
      groups.set(key, {
        id: epic?.id ?? null,
        title: epic ? epicTitle(epic.title) : "Cases with no epic",
        repo,
        htmlUrl: epic?.htmlUrl ?? null,
        open: epic ? epic.state === "open" : true,
        plan: epic ? (plans.get(epic.id) ?? null) : null,
        cases: [],
      });
    }
    const bodyExecution = caseExecution(c.body);
    const caseId = caseIdOfTitle(c.title);
    const epicNumber = epicNumberOfTitle(c.title);
    const sim = sims.byRepo.get(repo) ?? null;
    const named = sim && epicNumber !== null ? scenarioNameFor(epicNumber, caseId) : null;
    // The pack decides: a scenario file for the case means it is simulated and can run,
    // whatever the issue says (most case issues carry no Execution line at all).
    const inPack = named !== null && (sims.scenarios.get(repo)?.has(named) ?? false);
    const scenario = inPack ? named : null;
    const execution: CaseExecution | null = inPack ? { kind: "simulated" } : bodyExecution;
    groups.get(key)!.cases.push({
      id: c.id,
      title: caseTitle(c.title),
      caseId,
      status: caseStatus(c.factoryState, c.state === "open"),
      open: c.state === "open",
      state: c.factoryState,
      execution,
      simulated: latestSimulatedVerdict(simBodies.get(c.id) ?? []),
      repo,
      htmlUrl: c.htmlUrl,
      epicId: epic?.id ?? null,
      scenario,
      scenarioPath: scenario && sim ? `${sim.pack}/${scenario}.json` : null,
      runnable: Boolean(scenario && sim),
      updatedAt: c.ghUpdatedAt.toISOString(),
    });
  }
  // Open epics first, then by title.
  out.epics = [...groups.values()].sort((a, b) => Number(b.open) - Number(a.open) || a.title.localeCompare(b.title));
  return out;
}

/* ------------------------------------- runs ------------------------------------- */

type RunRow = typeof simTestRuns.$inferSelect;

export interface SimTestRunDto {
  id: string;
  by: string;
  at: string;
  scenarios: Array<{ name: string; caseIssueId: string | null; title: string | null }>;
  status: string;
  conclusion: string | null;
  runUrl: string | null;
  results: SimTestResult[] | null;
  error: string | null;
}

/** How often one run is looked up on GitHub, at most. */
const CHECK_EVERY_MS = 15_000;
/** A dispatch GitHub still shows no run for after this long is one that never started. */
const LOST_AFTER_MS = 30 * 60_000;
/** Runs created this long before the dispatch still count: clocks differ. */
const SKEW_MS = 60_000;

const ACTIVE = new Set(["dispatched", "queued", "in_progress"]);

function runStatusOf(ghStatus: string): string {
  if (ghStatus === "completed") return "completed";
  if (ghStatus === "in_progress") return "in_progress";
  return "queued"; // queued, requested, waiting, pending
}

/**
 * Bring one run up to date from GitHub: find the run the dispatch started,
 * follow it, and read its report once it is done. Never throws: what went
 * wrong is kept on the row for the page to say.
 */
async function refreshRun(deps: AppDeps, gh: UserClient, row: RunRow): Promise<RunRow> {
  const { db } = deps.dbh;
  const [owner, name] = split(row.runRepo);
  const set: Partial<RunRow> = { checkedAt: new Date() };
  try {
    let ghRunId = row.ghRunId;
    if (ghRunId === null) {
      const since = new Date(row.dispatchedAt.getTime() - SKEW_MS);
      const found = await gh.listDispatchedRuns(owner, name, row.workflow, since.toISOString());
      const mine = found.filter((r) => (r.actor?.login ?? "").toLowerCase() === row.actorLogin.toLowerCase() && Date.parse(r.created_at) >= since.getTime());
      const taken = mine.length
        ? new Set(
            (
              await db
                .select({ ghRunId: simTestRuns.ghRunId })
                .from(simTestRuns)
                .where(and(eq(simTestRuns.runRepo, row.runRepo), inArray(simTestRuns.ghRunId, mine.map((r) => r.id))))
            ).map((r) => r.ghRunId),
          )
        : new Set<number | null>();
      // The oldest run of this person's not yet claimed by another dispatch.
      const pick = mine.filter((r) => !taken.has(r.id)).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
      if (pick) {
        ghRunId = pick.id;
        Object.assign(set, { ghRunId: pick.id, runUrl: pick.html_url, status: runStatusOf(pick.status), conclusion: pick.conclusion });
      } else if (Date.now() - row.dispatchedAt.getTime() > LOST_AFTER_MS) {
        Object.assign(set, { status: "completed", conclusion: "not_found", resultError: "GitHub shows no run for this. It may not have started." });
      }
    } else {
      const run = await gh.getWorkflowRun(owner, name, ghRunId);
      Object.assign(set, { runUrl: run.html_url, status: runStatusOf(run.status), conclusion: run.conclusion });
    }
    if (ghRunId !== null && set.status === "completed" && row.results === null) {
      const artifacts = await gh.listRunArtifacts(owner, name, ghRunId);
      const art = artifacts.find((a) => a.name === row.reportArtifact && !a.expired);
      if (!art) {
        set.resultError =
          set.conclusion === "success" ? "The run left no report." : "The run ended before it wrote a report. Open the run to see why.";
      } else {
        const report = readSimReportZip(await gh.downloadArtifact(owner, name, art.id));
        if (!report) set.resultError = "The run's report could not be read.";
        else {
          set.results = row.scenarios.map((s) => {
            const hit = report.find((r) => r.name === s.name);
            return hit ? { name: s.name, result: hit.result, failures: hit.failures } : { name: s.name, result: "missing", failures: [] };
          });
          set.resultError = null;
        }
      }
    }
  } catch (err) {
    if (err instanceof SignInRequiredError) throw err;
    set.resultError =
      err instanceof GitHubHttpError
        ? `GitHub would not show the run on ${row.runRepo} (${githubMessage(err)}).`
        : `Could not reach GitHub: ${(err as Error).message}`;
  }
  set.updatedAt = new Date();
  const [updated] = await db.update(simTestRuns).set(set).where(eq(simTestRuns.id, row.id)).returning();
  return updated ?? row;
}

async function runDtos(deps: AppDeps, rows: RunRow[]): Promise<SimTestRunDto[]> {
  const caseIds = [...new Set(rows.flatMap((r) => r.scenarios.map((s) => s.caseIssueId)).filter((x): x is string => Boolean(x)))];
  const titles = new Map<string, string>();
  if (caseIds.length > 0) {
    for (const c of await deps.dbh.db.select({ id: issues.id, title: issues.title }).from(issues).where(inArray(issues.id, caseIds))) {
      titles.set(c.id, caseTitle(c.title));
    }
  }
  return rows.map((r) => ({
    id: r.id,
    by: r.actorLogin,
    at: r.dispatchedAt.toISOString(),
    scenarios: r.scenarios.map((s) => ({ name: s.name, caseIssueId: s.caseIssueId, title: s.caseIssueId ? (titles.get(s.caseIssueId) ?? null) : null })),
    status: r.status,
    conclusion: r.conclusion,
    runUrl: r.runUrl,
    results: r.results,
    error: r.resultError,
  }));
}

/** A project's recent runs, the unfinished ones brought up to date first. */
async function recentRuns(deps: AppDeps, ctx: RequestCtx, projectId: string, orgId: string, caseId?: string): Promise<SimTestRunDto[]> {
  const { db } = deps.dbh;
  let rows = await db
    .select()
    .from(simTestRuns)
    .where(and(eq(simTestRuns.orgId, orgId), eq(simTestRuns.projectId, projectId)))
    .orderBy(desc(simTestRuns.dispatchedAt))
    .limit(caseId ? 100 : 20);
  if (caseId) rows = rows.filter((r) => r.scenarios.some((s) => s.caseIssueId === caseId)).slice(0, 10);
  const due = rows.filter((r) => (ACTIVE.has(r.status) || (r.status === "completed" && r.results === null && r.resultError === null)) && (!r.checkedAt || Date.now() - r.checkedAt.getTime() > CHECK_EVERY_MS));
  if (due.length > 0) {
    const gh = userClient(deps, ctx);
    const fresh = new Map<string, RunRow>();
    for (const r of due) fresh.set(r.id, await refreshRun(deps, gh, r));
    rows = rows.map((r) => fresh.get(r.id) ?? r);
  }
  return runDtos(deps, rows);
}

function refuse(reply: FastifyReply, err: unknown, what: string, where: string) {
  if (err instanceof SignInRequiredError) return reply.code(401).send({ error: err.message, reauth: true });
  if (err instanceof GitHubHttpError) {
    const detail = githubMessage(err);
    if (err.status === 401) return reply.code(401).send({ error: `GitHub rejected your sign-in (${detail}) — sign in again`, reauth: true });
    if (err.status === 403 || err.status === 404) {
      return reply.code(403).send({
        error: `GitHub declined to ${what} on ${where}: ${detail}. This needs the Console's GitHub App granted Actions: write on ${where}, and your own write access to it.`,
      });
    }
    return reply.code(502).send({ error: `GitHub declined to ${what} on ${where}: ${detail}` });
  }
  return reply.code(502).send({ error: `could not reach GitHub to ${what} on ${where}: ${(err as Error).message}` });
}

/** A scenario file, read from the first branch that has it: staging, the epic's branch, the default. */
async function readScenario(gh: UserClient, repo: string, path: string, branches: string[]): Promise<{ content: string; ref: string } | null> {
  const [owner, name] = split(repo);
  for (const ref of [...new Set(branches)]) {
    const file = await gh.getFileAtRef(owner, name, path, ref).catch((err: unknown) => {
      if (err instanceof SignInRequiredError) throw err;
      return null;
    });
    if (file) return { content: file.content, ref };
  }
  return null;
}

export function registerProjectTestRoutes(app: FastifyInstance, deps: AppDeps): void {
  const db = deps.dbh.db;

  app.get<{ Querystring: { project?: string } }>("/api/tests", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    if (!req.query.project) return reply.code(400).send({ error: "pick a project" });
    const found = await loadProjectTests(deps, ctx, req.query.project, userClient(deps, ctx));
    if (!found) return reply.code(404).send({ error: "project not found" });
    const role = await orgRole(deps, ctx, found.project.orgId);
    return {
      ...found,
      epics: found.epics.map((e) => ({ ...e, cases: e.cases.map(listRow) })),
      canRun: canWrite(role) && found.repos.some((r) => r.sim !== null),
    };
  });

  app.get<{ Params: { id: string } }>("/api/tests/cases/:id", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const row = (
      await db
        .select({ c: issues, repo: repos })
        .from(issues)
        .innerJoin(repos, eq(repos.id, issues.repoId))
        .where(and(eq(issues.id, req.params.id), inArray(issues.orgId, ctx.orgIds), eq(issues.kind, "test")))
        .limit(1)
    )[0];
    if (!row) return reply.code(404).send({ error: "test case not found" });
    const { c, repo } = row;
    if (!repo.projectId) return reply.code(404).send({ error: "this test's repository is in no project" });
    const gh = userClient(deps, ctx);
    const all = await loadProjectTests(deps, ctx, repo.projectId, gh);
    const group = all?.epics.find((e) => e.cases.some((x) => x.id === c.id));
    const dto = group?.cases.find((x) => x.id === c.id);
    if (!all || !group || !dto) return reply.code(404).send({ error: "test case not found" });

    const history = await db
      .select({ author: comments.author, body: comments.body, isAgent: comments.isAgent, htmlUrl: comments.htmlUrl, at: comments.ghCreatedAt })
      .from(comments)
      .where(eq(comments.issueId, c.id))
      .orderBy(comments.ghCreatedAt);

    let scenario: { name: string; path: string; ref: string | null; content: string | null } | null = null;
    if (dto.scenario && dto.scenarioPath) {
      const epicNumber = epicNumberOfTitle(c.title);
      try {
        const got = await readScenario(gh, repo.fullName, dto.scenarioPath, [
          repo.stagingBranch ?? "staging",
          ...(epicNumber !== null ? [`factory/epic-${epicNumber}`] : []),
          repo.defaultBranch,
        ]);
        scenario = { name: dto.scenario, path: dto.scenarioPath, ref: got?.ref ?? null, content: got?.content ?? null };
      } catch (err) {
        return refuse(reply, err, "read the scenario", repo.fullName);
      }
    }
    const role = await orgRole(deps, ctx, all.project.orgId);
    return {
      project: all.project,
      epic: { id: group.id, title: group.title, htmlUrl: group.htmlUrl, plan: group.plan },
      case: dto,
      bodyHtml: renderMarkdown(c.body ?? "", { repoId: repo.id, repoFullName: repo.fullName }),
      history: history.map((h) => ({
        author: h.author,
        isAgent: h.isAgent,
        at: h.at.toISOString(),
        htmlUrl: h.htmlUrl,
        bodyHtml: renderMarkdown(h.body, { repoId: repo.id, repoFullName: repo.fullName }),
      })),
      scenario,
      canRun: canWrite(role) && dto.runnable,
      runs: await recentRuns(deps, ctx, all.project.id, all.project.orgId, c.id).catch(() => []),
    };
  });

  app.get<{ Querystring: { project?: string } }>("/api/tests/runs", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const project = req.query.project
      ? (await db.select().from(projects).where(and(eq(projects.id, req.query.project), inArray(projects.orgId, ctx.orgIds))).limit(1))[0]
      : undefined;
    if (!project) return reply.code(404).send({ error: "project not found" });
    try {
      return { runs: await recentRuns(deps, ctx, project.id, project.orgId) };
    } catch (err) {
      return refuse(reply, err, "read the runs", "GitHub");
    }
  });

  /**
   * Run one case, or a group, in the simulated environment. Every case must
   * be a simulated case of the project; the cases are grouped by the run repo
   * their repo names, and each group is one dispatch with `only` set.
   */
  app.post<{ Body: { projectId?: string; caseIds?: unknown } }>("/api/tests/runs", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const ids = Array.isArray(req.body?.caseIds) ? [...new Set(req.body!.caseIds.filter((x): x is string => typeof x === "string"))] : [];
    if (!req.body?.projectId) return reply.code(400).send({ error: "pick a project" });
    if (ids.length === 0) return reply.code(400).send({ error: "pick at least one test" });
    if (ids.length > 60) return reply.code(400).send({ error: "run at most 60 tests at a time" });
    const gh = userClient(deps, ctx);
    let all: ProjectTests | null;
    try {
      all = await loadProjectTests(deps, ctx, req.body.projectId, gh);
    } catch (err) {
      return refuse(reply, err, "read the testing settings", "your repositories");
    }
    if (!all) return reply.code(404).send({ error: "project not found" });
    if (!canWrite(await orgRole(deps, ctx, all.project.orgId))) return reply.code(403).send({ error: "viewers can read the tests but not run them" });
    const cases = all.epics.flatMap((e) => e.cases).filter((c) => ids.includes(c.id));
    if (cases.length !== ids.length) return reply.code(404).send({ error: "some of those tests are not in this project" });
    const notRunnable = cases.filter((c) => !c.runnable || !c.scenario || !isScenarioName(c.scenario));
    if (notRunnable.length > 0) {
      return reply.code(400).send({ error: `Only simulated tests can run here. Not simulated: ${notRunnable.map((c) => c.title).join("; ")}` });
    }
    const simOf = new Map(all.repos.map((r) => [r.fullName, r.sim]));
    const groups = new Map<string, { sim: SimulateDetails; cases: TestCaseDto[] }>();
    for (const c of cases) {
      const sim = simOf.get(c.repo)!;
      const key = `${sim.runRepo} ${sim.workflow}`;
      if (!groups.has(key)) groups.set(key, { sim, cases: [] });
      groups.get(key)!.cases.push(c);
    }
    const started: RunRow[] = [];
    for (const { sim, cases: group } of groups.values()) {
      const [owner, name] = split(sim.runRepo);
      const scenarios = [...new Map(group.map((c) => [c.scenario!, { name: c.scenario!, caseIssueId: c.id }])).values()];
      const dispatchedAt = new Date();
      let ran: { runId: number; htmlUrl: string | null } | null;
      try {
        const { default_branch } = await gh.getRepo(owner, name);
        ran = await gh.dispatchWorkflowForRun(owner, name, sim.workflow, default_branch, { only: scenarios.map((s) => s.name).join(",") });
      } catch (err) {
        if (started.length === 0) return refuse(reply, err, "start the simulated run", sim.runRepo);
        break; // the runs already started stand; the page shows them
      }
      const [row] = await db
        .insert(simTestRuns)
        .values({
          orgId: all.project.orgId,
          projectId: all.project.id,
          userId: ctx.userId,
          actorLogin: ctx.login,
          runRepo: sim.runRepo,
          workflow: sim.workflow,
          reportArtifact: sim.reportArtifact,
          scenarios,
          dispatchedAt,
          ...(ran ? { ghRunId: ran.runId, runUrl: ran.htmlUrl, status: "queued" } : {}),
        })
        .returning();
      started.push(row!);
    }
    return { runs: await runDtos(deps, started) };
  });
}
