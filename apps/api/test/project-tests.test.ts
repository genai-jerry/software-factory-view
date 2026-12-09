import { randomBytes } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { CredentialStore, encryptSecret, loadConfig } from "@console/core";
import { comments, estates, issues, memberships, orgs, projects, repos, sessions, shapeMessages, simTestRuns, users } from "@console/db";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppDeps } from "../src/context.js";
import { retainOrchestratorSecret } from "../src/orchestrator-secrets.js";
import { epicTitle } from "../src/routes/project-tests.js";
import { readTestsProposal, settlePendingAnswers, splitMocks, testsWorkBody } from "../src/routes/shape.js";
import { TESTS_INSTRUCTIONS } from "../src/shape-prompts.js";

/**
 * Compass → Tests: a project's system test cases by epic, one case with its
 * scenario and history, simulated runs of one case or a group (dispatched
 * with `only`, found afterwards, read from the report artifact), and the test
 * talk that proposes new cases and opens them as work.
 */

const MASTER_KEY = randomBytes(32).toString("base64");
const ORCH = "https://orch.invalid";
const cookie = "console_session=sess-1";
const viewerCookie = "console_session=sess-viewer";
const headers = (c = cookie) => ({ cookie: c, "x-console-csrf": "1", "content-type": "application/json" });

let app: Awaited<ReturnType<typeof buildApp>>;
let db: AppDeps["dbh"]["db"];
const id: Record<string, string> = {};

beforeEach(async () => {
  const pg = new PGlite();
  const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/migrations");
  for (const file of (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort()) {
    for (const stmt of (await readFile(join(migrationsDir, file), "utf8")).split("--> statement-breakpoint")) {
      if (stmt.trim()) await pg.exec(stmt.trim());
    }
  }
  db = drizzle(pg) as never;
  const cfg = loadConfig({
    CONSOLE_MASTER_KEY: MASTER_KEY,
    NODE_ENV: "test",
    ORCHESTRATOR_URL: ORCH,
    ORCHESTRATOR_DISPATCH_TOKEN: "dispatch-token",
    PUBLIC_ORIGIN: "https://sf.example.com",
  } as never);
  const deps: AppDeps = {
    cfg,
    dbh: { db, sql: null as never, close: async () => undefined },
    credentials: new CredentialStore({
      masterKey: MASTER_KEY,
      apiUrl: "https://api.invalid",
      load: async () => null,
      env: { appId: "1", privateKeyPem: "x", webhookSecret: "s", clientId: "c", clientSecret: "cs" },
    }),
    ingestQueue: { add: async () => undefined } as never,
    reconcileQueue: { add: async () => undefined } as never,
    openspecQueue: { add: async () => undefined } as never,
  };
  const user = (await db.insert(users).values({ ghUserId: 1, login: "alice", encryptedOauthToken: encryptSecret("t", MASTER_KEY) }).returning())[0]!;
  const viewer = (await db.insert(users).values({ ghUserId: 2, login: "vic", encryptedOauthToken: encryptSecret("v", MASTER_KEY) }).returning())[0]!;
  const org = (await db.insert(orgs).values({ name: "acme" }).returning())[0]!;
  await db.insert(memberships).values([
    { orgId: org.id, userId: user.id, role: "owner" },
    { orgId: org.id, userId: viewer.id, role: "viewer" },
  ]);
  await db.insert(sessions).values([
    { id: "sess-1", userId: user.id, expiresAt: new Date(Date.now() + 3600_000) },
    { id: "sess-viewer", userId: viewer.id, expiresAt: new Date(Date.now() + 3600_000) },
  ]);
  const estate = (await db.insert(estates).values({ orgId: org.id, name: "acme", installationId: 99 }).returning())[0]!;
  const project = (await db.insert(projects).values({ orgId: org.id, name: "Beacon" }).returning())[0]!;
  id.project = project.id;
  id.org = org.id;
  const mkRepo = async (name: string) =>
    (
      await db
        .insert(repos)
        .values({ orgId: org.id, estateId: estate.id, ghNodeId: `r-${name}`, fullName: `acme/${name}`, projectId: project.id, factoryEnabled: true, systemTests: true, stagingBranch: "staging" } as never)
        .returning()
    )[0]!;
  id.api = (await mkRepo("api")).id;
  id.web = (await mkRepo("web")).id;
  const mkIssue = async (repoId: string, n: number, title: string, over: Record<string, unknown> = {}) =>
    (
      await db
        .insert(issues)
        .values({
          orgId: org.id,
          repoId,
          ghNodeId: `i-${repoId}-${n}`,
          number: n,
          title,
          state: "open",
          htmlUrl: `https://github.com/x/issues/${n}`,
          ghUpdatedAt: new Date(),
          ...over,
        } as never)
        .returning()
    )[0]!;
  const epic = await mkIssue(id.api, 9, "feat(9): Missed calls get a text", { kind: "epic", factoryState: "factory:in-staging" });
  id.epic = epic.id;
  id.sim1 = (
    await mkIssue(id.api, 21, "test(9): ST-1 A missed call gets a text", {
      kind: "test",
      parentIssueId: epic.id,
      factoryState: "factory:test-failed",
      body: "**Execution:** simulated\nCovers: missed calls",
    })
  ).id;
  id.sim2 = (
    await mkIssue(id.api, 22, "test(9): ST-2 A second missed call sends no second text", {
      kind: "test",
      parentIssueId: epic.id,
      factoryState: "factory:manual-test",
      body: "**Execution:** simulated",
    })
  ).id;
  id.manual = (
    await mkIssue(id.api, 23, "test(9): ST-3 The voicemail greeting plays", {
      kind: "test",
      parentIssueId: epic.id,
      factoryState: "factory:manual-test",
      body: "**Execution:** manual — real audio",
    })
  ).id;
  const webEpic = await mkIssue(id.web, 3, "feat(3): Leads page", { kind: "epic", state: "closed" });
  id.webCase = (await mkIssue(id.web, 4, "test(3): ST-1 The leads page lists today's calls", { kind: "test", parentIssueId: webEpic.id, state: "closed", factoryState: "factory:test-passed" })).id;
  await db.insert(comments).values({
    orgId: org.id,
    issueId: id.sim1,
    ghNodeId: "c1",
    ghId: 1,
    author: "factory-bot",
    body: "**ST-1 failed in the simulated environment** — run [41](https://github.com/acme/infra/actions/runs/41) on `abc1234def56`.\n\n- step 2: no text sent\n\n<!-- sim-run: 41 abc1234def56 -->",
    isAgent: true,
    ghCreatedAt: new Date("2026-12-01T10:00:00Z"),
    ghUpdatedAt: new Date("2026-12-01T10:00:00Z"),
  });
  await retainOrchestratorSecret(deps, { orgId: org.id, name: "CLAUDE_CODE_OAUTH_TOKEN", value: "claude-token", updatedBy: "alice" });
  app = await buildApp(deps);
});

afterEach(() => vi.unstubAllGlobals());

function zipOf(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8");
    const data = deflateRawSync(raw);
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const file = (body: unknown) => ({ content: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)).toString("base64"), encoding: "base64", sha: "f1" });
const SIMULATE = { system_tests: true, simulate: { run_repo: "acme/infra", status_context: "acme/sim-scenarios", pack: "beacon/sim/scenarios" } };

type Answer = { status: number; body?: unknown; raw?: Buffer };
/** GitHub and the orchestrator, by method + path; anything unlisted is a 404. Records every call. */
function stub(routes: Record<string, Answer | ((body: unknown) => Answer)>, answer = "ok") {
  const calls: Array<{ method: string; path: string; search: string; body: Record<string, unknown> | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const u = new URL(String(url));
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      calls.push({ method, path: u.pathname, search: u.search, body });
      if (`${u.origin}` === ORCH) {
        if (u.pathname === "/asks") return Response.json({ id: body!.id, status: "running" }, { status: 202 });
        const polled = /^\/asks\/(.+)$/.exec(u.pathname);
        if (polled) return Response.json({ id: polled[1], status: "done", answer, model: "m", usage: { input_tokens: 1, output_tokens: 1 } });
      }
      const hit = routes[`${method} ${u.pathname}`];
      const got = typeof hit === "function" ? hit(body) : (hit ?? { status: 404, body: { message: "Not Found" } });
      if (got.raw) return new Response(got.raw, { status: got.status });
      return new Response(got.body === undefined ? null : JSON.stringify(got.body), { status: got.status, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

const BASE: Record<string, Answer> = {
  "GET /repos/acme/api/contents/.github/factory-testing.json": { status: 200, body: file(SIMULATE) },
  "GET /repos/acme/web/contents/.github/factory-testing.json": { status: 200, body: file({ system_tests: true }) },
  "GET /repos/acme/infra": { status: 200, body: { default_branch: "main", full_name: "acme/infra" } },
  // The pack: a case is simulated (and can run) when its scenario file is here.
  "GET /repos/acme/api/contents/beacon/sim/scenarios": {
    status: 200,
    body: ["9-st-1.json", "9-st-2.json", "README.md"].map((name) => ({ name, type: "file" })),
  },
};

type Tests = {
  canRun: boolean;
  repos: Array<{ fullName: string; sim: { runRepo: string; pack: string } | null }>;
  epics: Array<{ title: string; open: boolean; cases: Array<Record<string, unknown>> }>;
};

describe("GET /api/tests", () => {
  it("lists every case of the project by epic, with its state, kind, last simulated result and scenario", async () => {
    stub(BASE);
    const res = await app.inject({ method: "GET", url: `/api/tests?project=${id.project}`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Tests;
    expect(body.canRun).toBe(true);
    expect(body.repos.find((r) => r.fullName === "acme/api")?.sim).toMatchObject({ runRepo: "acme/infra", pack: "beacon/sim/scenarios" });
    expect(body.repos.find((r) => r.fullName === "acme/web")?.sim).toBeNull();
    // Open epics first; epic titles without their factory prefix.
    expect(body.epics.map((e) => e.title)).toEqual(["Missed calls get a text", "Leads page"]);
    const [first, second, third] = body.epics[0]!.cases;
    expect(first).toMatchObject({
      title: "A missed call gets a text",
      status: "failed",
      execution: { kind: "simulated" },
      simulated: { result: "failed", run: 41 },
      scenario: "9-st-1",
      runnable: true,
    });
    expect(typeof first!.updatedAt).toBe("string");
    // The list stays light: links, labels, scenario paths and failing steps are on the single test.
    for (const k of ["htmlUrl", "state", "caseId", "scenarioPath"]) expect(first).not.toHaveProperty(k);
    expect(first!.simulated).not.toHaveProperty("failures");
    expect(second).toMatchObject({ status: "ready", scenario: "9-st-2", runnable: true });
    expect(third).toMatchObject({ status: "ready", execution: { kind: "manual", reason: "real audio" }, scenario: null, runnable: false });
    expect(body.epics[1]!.cases[0]).toMatchObject({ status: "passed", runnable: false, scenario: null });
  });

  it("takes a case as simulated from its scenario file, not its issue text", async () => {
    // Real case issues carry no Execution line: only the pack says which ones are simulated.
    await db.update(issues).set({ body: "Part of #9\n\nSystem test case ST-1." }).where(eq(issues.id, id.sim1));
    try {
      stub({ ...BASE, "GET /repos/acme/api/contents/beacon/sim/scenarios": { status: 200, body: [{ name: "9-st-1.json", type: "file" }] } });
      const body = (await app.inject({ method: "GET", url: `/api/tests?project=${id.project}`, headers: { cookie } })).json() as Tests;
      const [first, second] = body.epics[0]!.cases;
      expect(first).toMatchObject({ execution: { kind: "simulated" }, scenario: "9-st-1", runnable: true });
      // Says simulated, but no scenario file is written yet: shown as simulated, cannot run.
      expect(second).toMatchObject({ execution: { kind: "simulated" }, scenario: null, runnable: false });
    } finally {
      await db.update(issues).set({ body: "**Execution:** simulated\nCovers: missed calls" }).where(eq(issues.id, id.sim1));
    }
  });

  it("asks for a project, and shows no other organisation's", async () => {
    stub(BASE);
    expect((await app.inject({ method: "GET", url: "/api/tests", headers: { cookie } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/tests?project=00000000-0000-0000-0000-000000000000", headers: { cookie } })).statusCode).toBe(404);
  });

  it("offers no run to a viewer", async () => {
    stub(BASE);
    const res = await app.inject({ method: "GET", url: `/api/tests?project=${id.project}`, headers: { cookie: viewerCookie } });
    expect((res.json() as Tests).canRun).toBe(false);
  });
});

describe("epic titles", () => {
  it("drop the factory prefix and any quotes or stray punctuation around the words", () => {
    expect(epicTitle("feat(9): Missed calls get a text")).toBe("Missed calls get a text");
    expect(epicTitle('feat(12): "Automatic detection of spammed lines')).toBe("Automatic detection of spammed lines");
    expect(epicTitle("feat(12): “Quoted idea”")).toBe("Quoted idea");
    expect(epicTitle("'Leads page' -")).toBe("Leads page");
    expect(epicTitle("Don't drop inner quotes")).toBe("Don't drop inner quotes");
    expect(epicTitle('""')).toBe('""');
  });
});

describe("GET /api/tests/cases/:id", () => {
  it("shows the case with its scenario file from staging and its history", async () => {
    const calls = stub({
      ...BASE,
      "GET /repos/acme/api/contents/beacon/sim/scenarios/9-st-1.json": { status: 200, body: file({ name: "9-st-1", covers: ["acme/api#9 ST-1"] }) },
    });
    const res = await app.inject({ method: "GET", url: `/api/tests/cases/${id.sim1}`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, any>;
    expect(body.epic).toMatchObject({ title: "Missed calls get a text" });
    expect(body.case).toMatchObject({ title: "A missed call gets a text", scenario: "9-st-1" });
    expect(body.scenario).toMatchObject({ path: "beacon/sim/scenarios/9-st-1.json", ref: "staging" });
    expect(JSON.parse(body.scenario.content)).toMatchObject({ covers: ["acme/api#9 ST-1"] });
    expect(body.history).toHaveLength(1);
    expect(body.history[0].bodyHtml).toContain("failed in the simulated environment");
    expect(body.canRun).toBe(true);
    expect(calls.find((c) => c.path.endsWith("9-st-1.json"))?.search).toBe("?ref=staging");
  });

  it("is a 404 for an issue that is not a case", async () => {
    stub(BASE);
    expect((await app.inject({ method: "GET", url: `/api/tests/cases/${id.epic}`, headers: { cookie } })).statusCode).toBe(404);
  });
});

describe("simulated runs", () => {
  const DISPATCH = "POST /repos/acme/infra/actions/workflows/sim-scenarios.yml/dispatches";

  it("runs a group with one dispatch naming every scenario, and refuses a manual case", async () => {
    const calls = stub({ ...BASE, [DISPATCH]: { status: 200, body: { workflow_run_id: 555, html_url: "https://github.com/acme/infra/actions/runs/555" } } });
    const refused = await app.inject({ method: "POST", url: "/api/tests/runs", headers: headers(), payload: { projectId: id.project, caseIds: [id.sim1, id.manual] } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toContain("The voicemail greeting plays");
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    const res = await app.inject({ method: "POST", url: "/api/tests/runs", headers: headers(), payload: { projectId: id.project, caseIds: [id.sim1, id.sim2] } });
    expect(res.statusCode).toBe(200);
    const sent = calls.filter((c) => c.method === "POST");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({ ref: "main", inputs: { only: "9-st-1,9-st-2" }, return_run_details: true });
    const { runs } = res.json() as { runs: Array<Record<string, any>> };
    expect(runs[0]).toMatchObject({ by: "alice", status: "queued", runUrl: "https://github.com/acme/infra/actions/runs/555" });
    expect(runs[0]!.scenarios.map((s: { title: string }) => s.title)).toEqual(["A missed call gets a text", "A second missed call sends no second text"]);
  });

  it("refuses a viewer", async () => {
    const calls = stub({ ...BASE, [DISPATCH]: { status: 204 } });
    const res = await app.inject({ method: "POST", url: "/api/tests/runs", headers: headers(viewerCookie), payload: { projectId: id.project, caseIds: [id.sim1] } });
    expect(res.statusCode).toBe(403);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("finds the run a plain dispatch started, follows it, and reads each scenario's result from the report", async () => {
    let dispatched = 0;
    const report = { scenarios: [{ name: "9-st-1", result: "fail", covers: ["acme/api#9 ST-1"], failures: ["step 2: no text sent"] }, { name: "other", result: "pass" }] };
    const routes: Record<string, Answer | ((b: unknown) => Answer)> = {
      ...BASE,
      // A GitHub that does not know return_run_details.
      [DISPATCH]: (b) => {
        if ((b as Record<string, unknown>).return_run_details) return { status: 422, body: { message: "Invalid request. \"return_run_details\" is not a permitted key." } };
        dispatched++;
        return { status: 204 };
      },
      "GET /repos/acme/infra/actions/workflows/sim-scenarios.yml/runs": {
        status: 200,
        body: {
          workflow_runs: [
            { id: 600, status: "queued", conclusion: null, html_url: "https://github.com/acme/infra/actions/runs/600", created_at: new Date().toISOString(), actor: { login: "someone-else" } },
            { id: 601, status: "in_progress", conclusion: null, html_url: "https://github.com/acme/infra/actions/runs/601", created_at: new Date().toISOString(), actor: { login: "alice" } },
          ],
        },
      },
    };
    stub(routes);
    const res = await app.inject({ method: "POST", url: "/api/tests/runs", headers: headers(), payload: { projectId: id.project, caseIds: [id.sim1] } });
    expect(res.statusCode).toBe(200);
    expect(dispatched).toBe(1);
    expect((res.json() as { runs: Array<{ status: string }> }).runs[0]!.status).toBe("dispatched");

    let list = await app.inject({ method: "GET", url: `/api/tests/runs?project=${id.project}`, headers: { cookie } });
    expect((list.json() as { runs: Array<Record<string, unknown>> }).runs[0]).toMatchObject({ status: "in_progress", runUrl: "https://github.com/acme/infra/actions/runs/601", results: null });

    // Done: the result comes from the run's report artifact.
    stub({
      ...routes,
      "GET /repos/acme/infra/actions/runs/601": { status: 200, body: { id: 601, status: "completed", conclusion: "failure", html_url: "https://github.com/acme/infra/actions/runs/601", created_at: "" } },
      "GET /repos/acme/infra/actions/runs/601/artifacts": { status: 200, body: { artifacts: [{ id: 77, name: "sim-scenarios-report", expired: false }] } },
      "GET /repos/acme/infra/actions/artifacts/77/zip": { status: 200, raw: zipOf({ "report.md": "x", "report.json": JSON.stringify(report) }) },
    });
    await db.update(simTestRuns).set({ checkedAt: null });
    list = await app.inject({ method: "GET", url: `/api/tests/runs?project=${id.project}`, headers: { cookie } });
    expect((list.json() as { runs: Array<Record<string, unknown>> }).runs[0]).toMatchObject({
      status: "completed",
      conclusion: "failure",
      results: [{ name: "9-st-1", result: "fail", failures: ["step 2: no text sent"] }],
      error: null,
    });
    // The case page shows the same run.
    const one = await app.inject({ method: "GET", url: `/api/tests/cases/${id.sim1}`, headers: { cookie } });
    expect((one.json() as { runs: unknown[] }).runs).toHaveLength(1);
  });

  it("says so when the run ended without a report", async () => {
    stub({
      ...BASE,
      [DISPATCH]: { status: 200, body: { workflow_run_id: 700, html_url: "u" } },
      "GET /repos/acme/infra/actions/runs/700": { status: 200, body: { id: 700, status: "completed", conclusion: "failure", html_url: "u", created_at: "" } },
      "GET /repos/acme/infra/actions/runs/700/artifacts": { status: 200, body: { artifacts: [] } },
    });
    await app.inject({ method: "POST", url: "/api/tests/runs", headers: headers(), payload: { projectId: id.project, caseIds: [id.sim2] } });
    const list = await app.inject({ method: "GET", url: `/api/tests/runs?project=${id.project}`, headers: { cookie } });
    expect((list.json() as { runs: Array<Record<string, unknown>> }).runs[0]).toMatchObject({ status: "completed", results: null, error: expect.stringContaining("before it wrote a report") });
  });
});

const PROPOSAL = {
  title: "Add tests for repeated missed calls",
  repo: "acme/api",
  change: "Missed calls get a text",
  cases: [
    { title: "Three missed calls in an hour send one text", preconditions: "A lead with a phone", steps: ["Call three times", "Do not answer"], expected: "One text", simulated: true },
    { title: "The text reads well", steps: ["Read it"], expected: "A person finds it clear", simulated: false },
  ],
};

describe("the test talk", () => {
  it("reads an add-tests proposal out of an answer, and only a valid one", () => {
    const split = splitMocks(`Two gaps.\n\n\`\`\`add-tests\n${JSON.stringify(PROPOSAL)}\n\`\`\``);
    expect(split.text).toContain("Add these tests");
    expect(split.testsProposal).toMatchObject({ title: PROPOSAL.title, repo: "acme/api", cases: [{ simulated: true }, { simulated: false }] });
    expect(readTestsProposal("{}")).toBeNull();
    expect(readTestsProposal("not json")).toBeNull();
    expect(readTestsProposal(JSON.stringify({ cases: [{ title: "x" }], repo: "bad repo" }))?.repo).toBeNull();
  });

  it("words the work so intake adds the cases, and the scenarios where there is a simulated environment", () => {
    const p = readTestsProposal(JSON.stringify(PROPOSAL))!;
    const body = testsWorkBody(p, { repo: "acme/api", projectName: "Beacon", simulated: { pack: "beacon/sim/scenarios" }, aboutCase: null });
    expect(body).toContain("## Problem / need");
    expect(body).toContain("system-tests/test-plan.md");
    expect(body).toContain("`beacon/sim/scenarios/`");
    expect(body).toContain("- Execution: simulated");
    expect(body).toContain("- Execution: manual");
    expect(body).toContain("adds tests only");
    const plain = testsWorkBody(p, { repo: "acme/web", projectName: null, simulated: null, aboutCase: null });
    expect(plain).not.toContain("scenario");
    expect(plain).not.toContain("Execution: simulated");
  });

  it("talks across the project with the case list in front, and opens proposed tests as work once", async () => {
    const calls = stub(
      {
        ...BASE,
        "POST /repos/acme/api/issues": { status: 201, body: { number: 80, html_url: "https://github.com/acme/api/issues/80", node_id: "I80", title: "x", state: "open", labels: [] } },
      },
      `Nothing covers repeated missed calls.\n\n\`\`\`add-tests\n${JSON.stringify(PROPOSAL)}\n\`\`\``,
    );
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(), payload: { kind: "tests", projectId: id.project } });
    expect(created.statusCode).toBe(200);
    const conv = (created.json() as { id: string }).id;
    const sent = await app.inject({ method: "POST", url: `/api/shape/${conv}/messages`, headers: headers(), payload: { text: "What is missing for missed calls?" } });
    expect(sent.statusCode).toBe(202);
    await settlePendingAnswers();
    const ask = calls.find((c) => c.path === "/asks")!.body!;
    expect(ask.instructions).toBe(TESTS_INSTRUCTIONS);
    expect(ask.mode).toBe("shape");
    expect(ask.branch).toBe("staging");
    expect(String(ask.context)).toContain('"A missed call gets a text": failed, simulated, last simulated run failed, scenario acme/api:beacon/sim/scenarios/9-st-1.json');
    expect(String(ask.context)).toContain("The voicemail greeting plays");
    expect((ask.repos as Array<{ repo: string }>).map((r) => r.repo)).toContain("web");

    // Its own list, apart from Shape's.
    const list = await app.inject({ method: "GET", url: `/api/shape?kind=tests&projectId=${id.project}&caseId=none`, headers: { cookie } });
    expect((list.json() as { conversations: unknown[] }).conversations).toHaveLength(1);
    expect(((await app.inject({ method: "GET", url: "/api/shape", headers: { cookie } })).json() as { conversations: unknown[] }).conversations).toHaveLength(0);

    const got = (await app.inject({ method: "GET", url: `/api/shape/${conv}`, headers: { cookie } })).json() as { messages: Array<{ id: string; testsProposal: unknown }> };
    const answer = got.messages.find((m) => m.testsProposal)!;
    expect(answer.testsProposal).toMatchObject({ title: PROPOSAL.title });

    // Not the Shape doors.
    expect((await app.inject({ method: "POST", url: `/api/shape/${conv}/work`, headers: headers(), payload: { title: "x" } })).statusCode).toBe(400);

    const opened = await app.inject({ method: "POST", url: `/api/shape/${conv}/tests`, headers: headers(), payload: { messageId: answer.id, repoId: id.api } });
    expect(opened.statusCode).toBe(200);
    expect(opened.json()).toMatchObject({ htmlUrl: "https://github.com/acme/api/issues/80" });
    const issue = calls.find((c) => c.method === "POST" && c.path === "/repos/acme/api/issues")!.body!;
    expect(issue.labels).toEqual(["factory:intake"]);
    expect(issue.title).toBe(PROPOSAL.title);
    expect(String(issue.body)).toContain("Three missed calls in an hour send one text");
    expect(String(issue.body)).toContain("`beacon/sim/scenarios/`");

    const again = await app.inject({ method: "POST", url: `/api/shape/${conv}/tests`, headers: headers(), payload: { messageId: answer.id, repoId: id.api } });
    expect(again.statusCode).toBe(409);
    expect(calls.filter((c) => c.method === "POST" && c.path === "/repos/acme/api/issues")).toHaveLength(1);
  });

  it("talks about one case on its epic's branch, and lets a viewer read but not add", async () => {
    const calls = stub(BASE, `Plain answer.\n\n\`\`\`add-tests\n${JSON.stringify(PROPOSAL)}\n\`\`\``);
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(), payload: { kind: "tests", caseId: id.sim1 } });
    const conv = (created.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/shape/${conv}/messages`, headers: headers(), payload: { text: "What does this check?" } });
    await settlePendingAnswers();
    const ask = calls.find((c) => c.path === "/asks")!.body!;
    expect(ask.branch).toBe("factory/epic-9");
    expect(String(ask.context)).toContain('one system test case: ST-1 "A missed call gets a text" of the change "Missed calls get a text"');
    const one = (await app.inject({ method: "GET", url: `/api/shape/${conv}`, headers: { cookie } })).json() as { conversation: { caseId: string; title: string } };
    expect(one.conversation).toMatchObject({ caseId: id.sim1, title: "About: A missed call gets a text" });
    expect(
      ((await app.inject({ method: "GET", url: `/api/shape?kind=tests&caseId=${id.sim1}`, headers: { cookie } })).json() as { conversations: unknown[] }).conversations,
    ).toHaveLength(1);
    const msg = (await db.select().from(shapeMessages).where(eq(shapeMessages.conversationId, conv))).find((m) => m.role === "assistant")!;
    // A viewer's own talk: reading is fine, opening work is not.
    const vconv = (
      (await app.inject({ method: "POST", url: "/api/shape", headers: headers(viewerCookie), payload: { kind: "tests", caseId: id.sim1 } })).json() as { id: string }
    ).id;
    await db.update(shapeMessages).set({ conversationId: vconv }).where(eq(shapeMessages.id, msg.id));
    const refused = await app.inject({ method: "POST", url: `/api/shape/${vconv}/tests`, headers: headers(viewerCookie), payload: { messageId: msg.id, repoId: id.api } });
    expect(refused.statusCode).toBe(403);
  });
});
