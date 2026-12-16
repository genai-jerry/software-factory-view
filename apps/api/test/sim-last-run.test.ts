import { randomBytes } from "node:crypto";
import { deflateRawSync, gzipSync } from "node:zlib";
import { CredentialStore, encryptSecret, loadConfig } from "@console/core";
import { estates, issues, memberships, orgs, projects, repos, sessions, shapeConversations, simTestRuns, users } from "@console/db";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppDeps } from "../src/context.js";
import { savePersonalToken } from "../src/personal-token.js";
import { settlePendingAnswers, simRunAcceptance } from "../src/routes/shape.js";
import { SIM_RUN_INSTRUCTIONS, SIM_RUN_SPEC_INSTRUCTIONS } from "../src/shape-prompts.js";
import { clearSimRunCache, parseCover, simRunContext, type SimLastRunView } from "../src/sim-last-run.js";

/**
 * Compass → Environments → Simulated runs: the last run that really tested
 * something (chosen by its report, never by its conclusion), its failures by
 * cause with the cases they cover, and the conversation about them that ends
 * in work.
 */

const MASTER_KEY = randomBytes(32).toString("base64");
const ORCH = "https://orch.invalid";
const cookie = "console_session=sess-1";
const headers = () => ({ cookie, "x-console-csrf": "1", "content-type": "application/json" });

let app: Awaited<ReturnType<typeof buildApp>>;
let db: AppDeps["dbh"]["db"];
const id: Record<string, string> = {};

beforeEach(async () => {
  clearSimRunCache();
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
  const org = (await db.insert(orgs).values({ name: "acme" }).returning())[0]!;
  id.org = org.id;
  await db.insert(memberships).values({ orgId: org.id, userId: user.id, role: "owner" });
  await db.insert(sessions).values({ id: "sess-1", userId: user.id, expiresAt: new Date(Date.now() + 3600_000) });
  const estate = (await db.insert(estates).values({ orgId: org.id, name: "acme", installationId: 99 }).returning())[0]!;
  const project = (await db.insert(projects).values({ orgId: org.id, name: "Beacon" }).returning())[0]!;
  id.project = project.id;
  const mkRepo = async (name: string) =>
    (
      await db
        .insert(repos)
        .values({ orgId: org.id, estateId: estate.id, ghNodeId: `r-${name}`, fullName: `acme/${name}`, projectId: project.id, factoryEnabled: true, systemTests: true, stagingBranch: "staging" } as never)
        .returning()
    )[0]!;
  id.api = (await mkRepo("api")).id;
  id.web = (await mkRepo("web")).id;
  const mkIssue = async (n: number, title: string, over: Record<string, unknown> = {}) =>
    (
      await db
        .insert(issues)
        .values({ orgId: org.id, repoId: id.api, ghNodeId: `i-${n}`, number: n, title, state: "open", htmlUrl: `https://github.com/acme/api/issues/${n}`, ghUpdatedAt: new Date(), ...over } as never)
        .returning()
    )[0]!;
  const epic = await mkIssue(9, "feat(9): Missed calls get a text", { kind: "epic" });
  id.case1 = (await mkIssue(21, "test(9): ST-1 A missed call gets a text", { kind: "test", parentIssueId: epic.id })).id;
  id.case2 = (await mkIssue(22, "test(9): ST-2 A second missed call sends no second text", { kind: "test", parentIssueId: epic.id })).id;
  await savePersonalToken(deps, user.id, "claude-token");
  app = await buildApp(deps);
});

afterEach(() => vi.unstubAllGlobals());

/** A zip of the given files, deflated: text or bytes. */
function zipOf(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === "string" ? Buffer.from(content, "utf8") : content;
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

const file = (body: unknown) => ({ content: Buffer.from(JSON.stringify(body)).toString("base64"), encoding: "base64", sha: "f1" });
const SIMULATE = { system_tests: true, simulate: { run_repo: "acme/infra", status_context: "acme/sim-scenarios", pack: "beacon/sim/scenarios" } };

const KEY_MISSING = "step 5 (scripts): making Variation 1 the main script failed: The script could not be put on Beacon voice: 'openai-realtime:gpt-realtime' needs the openai API key, which is not configured";
const TESTED = {
  run_id: "1d10cf68",
  api: "http://beacon-api:8787",
  started_at: "2026-12-13T09:07:35Z",
  finished_at: "2026-12-13T11:40:18Z",
  result: "fail",
  scenarios: [
    { name: "9-st-1", result: "fail", failures: [KEY_MISSING], missing_answers: [], covers: ["acme/api#9 ST-1"] },
    { name: "9-st-2", result: "fail", failures: [KEY_MISSING.replace("step 5", "step 8").replace("making Variation 1 the main script", "making Variation 2 the main script")], missing_answers: [], covers: ["acme/api#9 ST-2"] },
    { name: "9-st-3", result: "fail", failures: ["step 3 (expect): expected exactly 2 calls items with lead 'nina', found 1, at 2026-12-13T10:00:01Z"], missing_answers: [], covers: ["acme/api#9 ST-3"] },
    { name: "9-st-4", result: "pass", failures: [], missing_answers: [], covers: ["acme/api#9 ST-4"] },
    { name: "9-st-5", result: "skipped", failures: [], missing_answers: [], covers: [] },
  ],
};
const LOG = [
  "beacon-api-1  | 2026-12-13T09:32:59.602Z INFO started",
  "beacon-api-1  | 2026-12-13T09:32:59.603Z ERROR beacon.services.voice_model_spec.ModelSpecInvalid: 'openai-realtime:gpt-realtime' needs the openai API key, which is not configured",
  "beacon-api-1  | 2026-12-13T09:33:00.000Z ERROR beacon.services.voice_model_spec.ModelSpecInvalid: 'openai-realtime:gpt-realtime' needs the openai API key, which is not configured",
  "beacon-api-1  | 2026-12-13T09:34:00.000Z ERROR something else broke",
].join("\n");
const testedZip = () => zipOf({ "report.json": JSON.stringify(TESTED), "logs/beacon-api.log.gz": gzipSync(LOG) });
const ALL_SKIPPED = { ...TESTED, scenarios: TESTED.scenarios.map((s) => ({ ...s, result: "skipped", failures: [] })) };
const EMPTY = { ...TESTED, scenarios: [] };

type Answer = { status: number; body?: unknown; raw?: Buffer };
function stub(routes: Record<string, Answer>, answer = "ok") {
  const calls: Array<{ method: string; path: string; search: string; body: Record<string, unknown> | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const u = new URL(String(url));
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      calls.push({ method, path: u.pathname, search: u.search, body });
      if (u.origin === ORCH) {
        if (u.pathname === "/asks") return Response.json({ id: body!.id, status: "running" }, { status: 202 });
        const polled = /^\/asks\/(.+)$/.exec(u.pathname);
        if (polled) return Response.json({ id: polled[1], status: "done", answer, model: "m", usage: { input_tokens: 1, output_tokens: 1 } });
      }
      const got = routes[`${method} ${u.pathname}`] ?? { status: 404, body: { message: "Not Found" } };
      if (got.raw) return new Response(got.raw, { status: got.status });
      return new Response(got.body === undefined ? null : JSON.stringify(got.body), { status: got.status, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

const artifact = (aid: number, runId: number, over: Record<string, unknown> = {}) => ({
  id: aid,
  name: "sim-scenarios-report",
  expired: false,
  created_at: "2026-12-13T11:41:35Z",
  workflow_run: { id: runId, head_sha: "abc" },
  ...over,
});
const run = (rid: number, created: string, over: Record<string, unknown> = {}) => ({
  id: rid,
  status: "completed",
  conclusion: "success",
  event: "workflow_run",
  created_at: created,
  html_url: `https://github.com/acme/infra/actions/runs/${rid}`,
  ...over,
});

/**
 * The run repo's history: newest first, an artifact whose report skipped
 * everything (300), one with no scenarios (200), then the run that tested
 * (100). Three later runs left no report (held or batched) and one runs now.
 */
const HISTORY: Record<string, Answer> = {
  "GET /repos/acme/api/contents/.github/factory-testing.json": { status: 200, body: file(SIMULATE) },
  "GET /repos/acme/web/contents/.github/factory-testing.json": { status: 200, body: file({ system_tests: true }) },
  "GET /repos/acme/infra/actions/artifacts": { status: 200, body: { artifacts: [artifact(3, 300), artifact(2, 200), artifact(1, 100)] } },
  "GET /repos/acme/infra/actions/artifacts/3/zip": { status: 200, raw: zipOf({ "report.json": JSON.stringify(ALL_SKIPPED) }) },
  "GET /repos/acme/infra/actions/artifacts/2/zip": { status: 200, raw: zipOf({ "report.json": JSON.stringify(EMPTY) }) },
  "GET /repos/acme/infra/actions/artifacts/1/zip": { status: 200, raw: testedZip() },
  "GET /repos/acme/infra/actions/workflows/sim-scenarios.yml/runs": {
    status: 200,
    body: {
      workflow_runs: [
        run(500, "2026-12-15T10:00:00Z", { status: "in_progress", conclusion: null, run_started_at: "2026-12-15T10:00:05Z" }),
        run(400, "2026-12-14T10:00:00Z"),
        run(300, "2026-12-14T09:00:00Z"),
        run(200, "2026-12-13T20:00:00Z"),
        run(100, "2026-12-13T09:05:27Z", { conclusion: "failure", event: "workflow_dispatch" }),
        run(50, "2026-12-12T09:00:00Z"),
      ],
    },
  },
  "GET /repos/acme/api/commits/staging/status": {
    status: 200,
    body: { sha: "1234567890abcdef1234567890abcdef12345678", statuses: [{ context: "acme/sim-scenarios", state: "failure", description: "2 of 4 failed", target_url: "https://github.com/acme/infra/actions/runs/100" }] },
  },
};

type View = SimLastRunView;

describe("GET /api/sim-runs/last-run", () => {
  it("passes over runs that tested nothing and shows the newest that did, failures by cause with case titles", async () => {
    const calls = stub(HISTORY);
    const res = await app.inject({ method: "GET", url: "/api/sim-runs/last-run?runRepo=acme/infra", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const view = res.json() as View;
    expect(view.run).toMatchObject({ id: 100, url: "https://github.com/acme/infra/actions/runs/100", artifactId: 1, api: "http://beacon-api:8787", conclusion: "failure" });
    expect(view.run!.tested).toEqual([{ repo: "acme/api", sha: "1234567890abcdef1234567890abcdef12345678" }]);
    // A skipped scenario neither passed nor failed.
    expect(view.counts).toEqual({ total: 5, passed: 1, failed: 3, other: 1 });
    // The two key failures are one cause; the call count is another.
    expect(view.groups.map((g) => g.count)).toEqual([2, 1]);
    expect(view.groups[0]!.cause).toContain("needs the openai API key");
    expect(view.groups[0]!.scenarios.map((s) => s.name)).toEqual(["9-st-1", "9-st-2"]);
    expect(view.groups[0]!.scenarios[0]!.cases[0]).toMatchObject({ id: id.case1, title: "A missed call gets a text", epicTitle: "Missed calls get a text" });
    expect(view.groups[0]!.scenarios[0]!.scenarioPath).toBe("beacon/sim/scenarios/9-st-1.json");
    // A case Compass does not hold is named in words, never by number.
    expect(view.groups[1]!.scenarios[0]!.cases[0]!.title).toBe("A case Compass has not read yet");
    // 400, 300 and 200 came after it and tested nothing; 500 runs now.
    expect(view.laterUntested).toBe(3);
    expect(view.inProgress).toEqual({ startedAt: "2026-12-15T10:00:05Z", url: "https://github.com/acme/infra/actions/runs/500" });
    expect(calls.find((c) => c.path === "/repos/acme/infra/actions/artifacts")!.search).toContain("name=sim-scenarios-report");
  });

  it("reads each report once: the parsed run and the reports that tested nothing are kept", async () => {
    const calls = stub(HISTORY);
    await app.inject({ method: "GET", url: "/api/sim-runs/last-run?runRepo=acme/infra", headers: { cookie } });
    await app.inject({ method: "GET", url: "/api/sim-runs/last-run?runRepo=acme/infra", headers: { cookie } });
    for (const n of [1, 2, 3]) expect(calls.filter((c) => c.path === `/repos/acme/infra/actions/artifacts/${n}/zip`)).toHaveLength(1);
  });

  it("skips runs with no or an expired report, and the Tests page's own runs of a few scenarios", async () => {
    await db.insert(simTestRuns).values({ orgId: id.org, actorLogin: "alice", runRepo: "acme/infra", workflow: "sim-scenarios.yml", scenarios: [], ghRunId: 300 });
    const calls = stub({
      ...HISTORY,
      "GET /repos/acme/infra/actions/artifacts": { status: 200, body: { artifacts: [artifact(3, 300), artifact(9, 250, { expired: true }), artifact(1, 100)] } },
    });
    const view = (await app.inject({ method: "GET", url: "/api/sim-runs/last-run?runRepo=acme/infra", headers: { cookie } })).json() as View;
    expect(view.run?.id).toBe(100);
    expect(calls.some((c) => c.path.endsWith("/artifacts/3/zip") || c.path.endsWith("/artifacts/9/zip"))).toBe(false);
    // The Tests page's run is not one that "tested nothing".
    expect(view.laterUntested).toBe(2);
  });

  it("says so, and points at Run now, when no report shows a run that tested anything", async () => {
    stub({ ...HISTORY, "GET /repos/acme/infra/actions/artifacts": { status: 200, body: { artifacts: [artifact(3, 300), artifact(2, 200)] } } });
    const view = (await app.inject({ method: "GET", url: "/api/sim-runs/last-run?runRepo=acme/infra", headers: { cookie } })).json() as View;
    expect(view.run).toBeNull();
    expect(view.reason).toContain("Run now");
    expect(view.laterUntested).toBe(5);
    stub({ ...HISTORY, "GET /repos/acme/infra/actions/artifacts": { status: 200, body: { artifacts: [] } } });
    const none = (await app.inject({ method: "GET", url: "/api/sim-runs/last-run?runRepo=acme/infra", headers: { cookie } })).json() as View;
    expect(none.reason).toContain("No run has left a report");
  });

  it("refuses a run repo no repository of the user's names", async () => {
    stub(HISTORY);
    const res = await app.inject({ method: "GET", url: "/api/sim-runs/last-run?runRepo=acme/elsewhere", headers: { cookie } });
    expect(res.statusCode).toBe(404);
  });
});

describe("the conversation about a run", () => {
  it("reads covers", () => {
    expect(parseCover("genai-jerry/beacon-api#1130 ST-13")).toEqual({ repo: "genai-jerry/beacon-api", epic: 1130, caseId: "ST-13" });
    expect(parseCover("nonsense")).toBeNull();
  });

  it("is told the run, the cause asked about first with every scenario and its case, and the log lines", () => {
    const view: View = {
      runRepo: "acme/infra",
      run: { id: 100, url: "https://github.com/acme/infra/actions/runs/100", startedAt: "2026-12-13T09:07:35Z", finishedAt: null, conclusion: "failure", event: null, artifactId: 1, api: "http://beacon-api:8787", tested: [] },
      counts: { total: 3, passed: 1, failed: 2, other: 0 },
      groups: [
        { key: "a", cause: "Expected N calls", example: "expected 2 calls", count: 1, scenarios: [{ name: "9-st-3", result: "fail", failures: ["expected 2 calls"], cases: [], scenarioPath: null }] },
        {
          key: "b",
          cause: "Needs the openai API key",
          example: "needs the openai API key",
          count: 1,
          scenarios: [{ name: "9-st-1", result: "fail", failures: ["needs the openai API key"], cases: [{ id: "x", title: "A missed call gets a text", epicId: "e", epicTitle: "Missed calls get a text", repo: "acme/api" }], scenarioPath: "beacon/sim/scenarios/9-st-1.json" }],
        },
      ],
      laterUntested: 0,
      inProgress: null,
      reason: null,
    };
    const ctx = simRunContext(view, { general: "[beacon-api] ERROR other\n", byGroup: new Map([["b", "[beacon-api] ERROR ModelSpecInvalid\n"]]) }, "b");
    expect(ctx).toContain("1 of 3 scenarios passed, 2 failed");
    expect(ctx).toContain('The person asked about one cause: "Needs the openai API key"');
    // The cause asked about comes first.
    expect(ctx.indexOf("Cause 1: Needs the openai API key")).toBeGreaterThan(0);
    expect(ctx).toContain('9-st-1 (beacon/sim/scenarios/9-st-1.json), covers "A missed call gets a text" of the change "Missed calls get a text"');
    expect(ctx).toContain("[beacon-api] ERROR ModelSpecInvalid");
    expect(ctx).toContain("No log line names this cause.");
    expect(ctx).toContain("Other errors in the logs");
  });

  it("opens on one cause with the run fixed in, answers with the sim-run instructions, and opens the fix as work with the run as acceptance", async () => {
    const calls = stub(
      {
        ...HISTORY,
        "POST /repos/acme/api/issues": { status: 201, body: { number: 80, html_url: "https://github.com/acme/api/issues/80", node_id: "I80", title: "x", state: "open", labels: [] } },
      },
      'Environment: the sim has no openai key.\n\n```open-as-work\n{"title": "Fix: scripts fail without a voice key", "fast": false}\n```',
    );
    const view = (await app.inject({ method: "GET", url: "/api/sim-runs/last-run?runRepo=acme/infra", headers: { cookie } })).json() as View;
    const group = view.groups[0]!;
    // A newer run since the page loaded: ask again.
    const stale = await app.inject({ method: "POST", url: "/api/shape", headers: headers(), payload: { kind: "sim-run", runRepo: "acme/infra", artifactId: 99, group: group.key } });
    expect(stale.statusCode).toBe(409);
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(), payload: { kind: "sim-run", runRepo: "acme/infra", artifactId: 1, group: group.key } });
    expect(created.statusCode).toBe(200);
    const conv = (created.json() as { id: string }).id;
    const row = (await db.select().from(shapeConversations).where(eq(shapeConversations.id, conv)))[0]!;
    expect(row).toMatchObject({ kind: "sim-run", repoId: id.api, scope: "project" });
    expect(row.simRun).toMatchObject({ runId: 100, artifactId: 1, group: group.key, scenarios: ["9-st-1", "9-st-2"] });
    expect(row.simRun!.context).toContain("ModelSpecInvalid");

    const sent = await app.inject({ method: "POST", url: `/api/shape/${conv}/messages`, headers: headers(), payload: { text: "What does this break for users?" } });
    expect(sent.statusCode).toBe(202);
    await settlePendingAnswers();
    const ask = calls.find((c) => c.path === "/asks")!.body!;
    expect(ask.instructions).toBe(SIM_RUN_INSTRUCTIONS);
    expect(ask.mode).toBe("investigate");
    expect(ask.branch).toBe("staging");
    expect(String(ask.context)).toContain("needs the openai API key");
    expect(String(ask.context)).toContain('"A missed call gets a text" of the change "Missed calls get a text"');

    const got = (await app.inject({ method: "GET", url: `/api/shape/${conv}`, headers: { cookie } })).json() as {
      conversation: { simRun: { runUrl: string; scenarios: number }; project: { repos: unknown[] } };
      messages: Array<{ workProposal: unknown }>;
    };
    expect(got.conversation.simRun).toMatchObject({ runUrl: "https://github.com/acme/infra/actions/runs/100", scenarios: 2 });
    expect(got.conversation.project.repos).toHaveLength(2);
    expect(got.messages.some((m) => m.workProposal)).toBe(true);

    // Its own list, apart from Shape's.
    expect(((await app.inject({ method: "GET", url: "/api/shape?kind=sim-run", headers: { cookie } })).json() as { conversations: unknown[] }).conversations).toHaveLength(1);
    expect(((await app.inject({ method: "GET", url: "/api/shape", headers: { cookie } })).json() as { conversations: unknown[] }).conversations).toHaveLength(0);

    await app.inject({ method: "PUT", url: `/api/shape/${conv}/spec`, headers: headers(), payload: { spec: "## Problem / need\n\nScripts fail.\n\n## Desired outcome\n\n- Acceptance: the next full simulated run passes these scenarios: 9-st-1, 9-st-2." } });
    const opened = await app.inject({ method: "POST", url: `/api/shape/${conv}/work`, headers: headers(), payload: { title: "Fix: scripts fail without a voice key", repoId: id.api } });
    expect(opened.statusCode).toBe(200);
    const issue = calls.find((c) => c.method === "POST" && c.path === "/repos/acme/api/issues")!.body!;
    expect(String(issue.body)).toContain("## Acceptance");
    expect(String(issue.body)).toContain("`9-st-1`, `9-st-2`");
    expect(String(issue.body)).toContain("<!-- analysed in Compass: https://sf.example.com/sim-run/");
  });

  it("writes the fix plan with the sim-run form", async () => {
    const flat = SIM_RUN_SPEC_INSTRUCTIONS.split(/\s+/).join(" ");
    expect(flat).toContain("For a person (not code):");
    expect(flat).toContain("Acceptance: the next full simulated run passes these scenarios");
    const text = simRunAcceptance({ runRepo: "acme/infra", runUrl: "https://x/runs/1", scenarios: ["9-st-1"], groupCause: null });
    expect(text).toContain("a full run of the scenarios in acme/infra");
    expect(text).not.toMatch(/#\d/);
  });
});
