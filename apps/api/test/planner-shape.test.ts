import { randomBytes } from "node:crypto";
import { CredentialStore, encryptSecret, loadConfig } from "@console/core";
import { estates, memberships, orgs, plannerComments, plannerItemProjects, plannerItems, projectMembers, projects, repos, sessions, shapeConversations, users } from "@console/db";
import { and, asc, eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppDeps } from "../src/context.js";
import { plannerGrounding } from "../src/routes/planner.js";

/**
 * Start a Shape or Investigate conversation from a planner item (openspec
 * 210-compass-planner, Task 6). Scenarios: Shaping an idea, Investigating a
 * bug, The conversation stays private, Starting a second conversation, The
 * conversation links back (the data), Status changes are logged (the
 * automatic Shaping move).
 */

const MASTER_KEY = randomBytes(32).toString("base64");
let deps: AppDeps;
let app: Awaited<ReturnType<typeof buildApp>>;
const headers = (sess: string) => ({ cookie: `console_session=${sess}`, "x-console-csrf": "1", "content-type": "application/json" });
const id: Record<string, string> = {};

beforeAll(async () => {
  const pg = new PGlite();
  const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/migrations");
  for (const file of (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort()) {
    for (const stmt of (await readFile(join(migrationsDir, file), "utf8")).split("--> statement-breakpoint")) {
      if (stmt.trim()) await pg.exec(stmt.trim());
    }
  }
  const db = drizzle(pg) as never;
  const cfg = loadConfig({ CONSOLE_MASTER_KEY: MASTER_KEY, GITHUB_APP_WEBHOOK_SECRET: "s", NODE_ENV: "test", GITHUB_API_URL: "https://api.invalid" } as never);
  deps = {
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
  app = await buildApp(deps);

  const d = deps.dbh.db;
  const mk = async (gh: number, login: string, name: string | null) =>
    (await d.insert(users).values({ ghUserId: gh, login, name, encryptedOauthToken: encryptSecret("t", MASTER_KEY) }).returning())[0]!;
  const anna = await mk(1, "anna", "Anna Member");
  const ben = await mk(2, "ben", null);
  const vic = await mk(3, "vic", "Vic Viewer");
  const gus = await mk(4, "gus", "Gus Globex");
  const acme = (await d.insert(orgs).values({ name: "acme" }).returning())[0]!;
  const globex = (await d.insert(orgs).values({ name: "globex" }).returning())[0]!;
  await d.insert(memberships).values([
    { orgId: acme.id, userId: anna.id, role: "member" },
    { orgId: acme.id, userId: ben.id, role: "member" },
    { orgId: acme.id, userId: vic.id, role: "viewer" },
    { orgId: globex.id, userId: gus.id, role: "member" },
  ]);
  const exp = new Date(Date.now() + 3600_000);
  await d.insert(sessions).values([
    { id: "s-anna", userId: anna.id, expiresAt: exp },
    { id: "s-ben", userId: ben.id, expiresAt: exp },
    { id: "s-vic", userId: vic.id, expiresAt: exp },
    { id: "s-gus", userId: gus.id, expiresAt: exp },
  ]);
  const estate = (await d.insert(estates).values({ orgId: acme.id, name: "acme", installationId: 1 }).returning())[0]!;
  const gestate = (await d.insert(estates).values({ orgId: globex.id, name: "globex", installationId: 2 }).returning())[0]!;
  const beacon = (await d.insert(projects).values({ orgId: acme.id, name: "Beacon" }).returning())[0]!;
  const repo = (await d.insert(repos).values({ orgId: acme.id, estateId: estate.id, ghNodeId: "R1", fullName: "acme/beacon-api", projectId: beacon.id, factoryEnabled: true }).returning())[0]!;
  const grepo = (await d.insert(repos).values({ orgId: globex.id, estateId: gestate.id, ghNodeId: "R2", fullName: "globex/app" }).returning())[0]!;
  id.acme = acme.id;
  id.anna = anna.id;
  id.ben = ben.id;
  id.repo = repo.id;
  id.grepo = grepo.id;
  id.beacon = beacon.id;

  const seeded = await d
    .insert(plannerItems)
    .values([
      { orgId: acme.id, area: "Main", title: "Callback reminders", kind: "idea", priority: "high", status: "new", reportedBy: "Internal", reportedOn: "2026-11-16" },
      { orgId: acme.id, area: "Main", title: "Calls marked NotConnected", kind: "bug", priority: "urgent", status: "new", reportedBy: "Internal", reportedOn: "2026-11-16" },
      { orgId: acme.id, area: "Queries", title: "Call back time", kind: "query", priority: "low", status: "new", reportedBy: "Internal", reportedOn: "2026-11-18" },
      { orgId: acme.id, area: "", title: "Second link", kind: "idea", priority: "medium", status: "new", reportedBy: "Internal", reportedOn: "2026-11-18" },
      { orgId: globex.id, area: "", title: "Globex secret", kind: "idea", priority: "medium", status: "new", reportedBy: "Gus", reportedOn: "2026-11-20" },
    ])
    .returning({ id: plannerItems.id, title: plannerItems.title, orgId: plannerItems.orgId });
  for (const s of seeded) id[s.title] = s.id;
  await d.insert(plannerItemProjects).values(seeded.filter((s) => s.orgId === acme.id).map((s) => ({ itemId: s.id, projectId: beacon.id })));
  await d.insert(projectMembers).values([anna, ben, vic].map((u) => ({ projectId: beacon.id, userId: u.id })));
  await d.insert(plannerComments).values([
    { orgId: acme.id, itemId: id["Callback reminders"]!, entry: "comment", authorKind: "import", authorName: "Sheet import", body: "16-Nov: asked by the sales team", ordinal: 0 },
    { orgId: acme.id, itemId: id["Callback reminders"]!, entry: "comment", authorKind: "import", authorName: "Sheet import", body: "17-Nov: wants SMS too", ordinal: 1 },
  ]);
}, 60_000);

const start = (sess: string, body: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/api/shape", headers: headers(sess), payload: body });

async function itemRow(itemId: string) {
  return (await deps.dbh.db.select().from(plannerItems).where(eq(plannerItems.id, itemId)).limit(1))[0]!;
}
async function logOf(itemId: string) {
  return deps.dbh.db.select().from(plannerComments).where(eq(plannerComments.itemId, itemId)).orderBy(asc(plannerComments.createdAt), asc(plannerComments.ordinal));
}

describe("starting a conversation from a planner item", () => {
  it("shapes an idea in the picked repository and moves the item to Shaping (Shaping an idea)", async () => {
    // With no lane picked, the item's kind decides; its title names the conversation.
    const res = await start("s-anna", { repoId: id.repo, plannerItemId: id["Callback reminders"], title: "ignored" });
    expect(res.statusCode).toBe(200);
    const convId = (res.json() as { id: string }).id;
    const conv = (await deps.dbh.db.select().from(shapeConversations).where(eq(shapeConversations.id, convId)))[0]!;
    expect(conv).toMatchObject({ kind: "shape", repoId: id.repo, title: "Callback reminders", plannerItemId: id["Callback reminders"], userId: id.anna });

    const item = await itemRow(id["Callback reminders"]!);
    expect(item).toMatchObject({ status: "shaping", conversationId: convId, conversationUserId: id.anna });
    const log = await logOf(item.id);
    const status = log.filter((c) => c.entry === "status");
    expect(status).toHaveLength(1);
    expect(status[0]).toMatchObject({ fromStatus: "new", toStatus: "shaping", authorKind: "person", authorName: "Anna Member", body: "Status: New → Shaping" });
    expect(log.some((c) => c.entry === "comment" && c.body === "Started a Shape conversation" && c.authorName === "Anna Member")).toBe(true);

    // Everyone in the organisation sees the link and who started it.
    const asBen = await app.inject({ method: "GET", url: `/api/planner/${item.id}`, headers: headers("s-ben") });
    expect((asBen.json() as { item: { conversation: unknown } }).item.conversation).toEqual({ id: convId, kind: "shape", title: "Callback reminders", startedBy: "Anna Member", mine: false });
    const asAnna = await app.inject({ method: "GET", url: `/api/planner/${item.id}`, headers: headers("s-anna") });
    expect((asAnna.json() as { item: { conversation: { mine: boolean } } }).item.conversation.mine).toBe(true);
  });

  it("investigates a bug, and the person's pick wins over the kind (Investigating a bug)", async () => {
    const bug = await start("s-anna", { projectId: id.beacon, plannerItemId: id["Calls marked NotConnected"] });
    expect(bug.statusCode).toBe(200);
    const bugConv = (await deps.dbh.db.select().from(shapeConversations).where(eq(shapeConversations.id, (bug.json() as { id: string }).id)))[0]!;
    expect(bugConv).toMatchObject({ kind: "investigate", scope: "project", plannerItemId: id["Calls marked NotConnected"] });
    expect((await itemRow(id["Calls marked NotConnected"]!)).status).toBe("shaping");
    expect((await logOf(id["Calls marked NotConnected"]!)).some((c) => c.body === "Started an investigation")).toBe(true);

    const query = await start("s-anna", { repoId: id.repo, plannerItemId: id["Call back time"], kind: "investigate" });
    expect(query.statusCode).toBe(200);
    const qConv = (await deps.dbh.db.select().from(shapeConversations).where(eq(shapeConversations.id, (query.json() as { id: string }).id)))[0]!;
    expect(qConv.kind).toBe("investigate");
  });

  it("opens the linked conversation to the team (conversations are shared across the team)", async () => {
    const convId = (await itemRow(id["Callback reminders"]!)).conversationId!;
    const other = await app.inject({ method: "GET", url: `/api/shape/${convId}`, headers: headers("s-ben") });
    expect(other.statusCode).toBe(200);
    expect(other.json()).toMatchObject({ conversation: { mine: false } });
    const mine = await app.inject({ method: "GET", url: `/api/shape/${convId}`, headers: headers("s-anna") });
    expect(mine.statusCode).toBe(200);
    // The conversation links back to its item (The conversation links back).
    expect((mine.json() as { conversation: { plannerItem: unknown } }).conversation.plannerItem).toEqual({ id: id["Callback reminders"], title: "Callback reminders" });
    const list = await app.inject({ method: "GET", url: "/api/shape", headers: headers("s-anna") });
    const row = (list.json() as { conversations: Array<{ id: string; plannerItemId: string | null }> }).conversations.find((c) => c.id === convId)!;
    expect(row.plannerItemId).toBe(id["Callback reminders"]);
  });

  it("refuses a second conversation naming who holds the link, and replaces it when confirmed (Starting a second conversation)", async () => {
    const itemId = id["Second link"]!;
    const first = await start("s-anna", { repoId: id.repo, plannerItemId: itemId });
    expect(first.statusCode).toBe(200);
    const firstId = (first.json() as { id: string }).id;
    const before = (await deps.dbh.db.select().from(shapeConversations).where(eq(shapeConversations.id, firstId)))[0]!;

    const refused = await start("s-ben", { repoId: id.repo, plannerItemId: itemId });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: "Anna Member already started a conversation on this item", linkedBy: "Anna Member", conversationTitle: "Second link" });
    // Nothing was created for ben, and the link stands.
    expect(await deps.dbh.db.select().from(shapeConversations).where(eq(shapeConversations.userId, id.ben!))).toHaveLength(0);
    expect((await itemRow(itemId)).conversationId).toBe(firstId);

    const replaced = await start("s-ben", { repoId: id.repo, plannerItemId: itemId, replace: true });
    expect(replaced.statusCode).toBe(200);
    const secondId = (replaced.json() as { id: string }).id;
    const item = await itemRow(itemId);
    expect(item).toMatchObject({ conversationId: secondId, conversationUserId: id.ben, status: "shaping" });
    // The old conversation is left exactly as it was.
    const after = (await deps.dbh.db.select().from(shapeConversations).where(eq(shapeConversations.id, firstId)))[0]!;
    expect(after).toEqual(before);
    // Already Shaping: no second status entry, but the new start is logged.
    const log = await logOf(itemId);
    expect(log.filter((c) => c.entry === "status")).toHaveLength(1);
    expect(log.filter((c) => c.body === "Started a Shape conversation").map((c) => c.authorName)).toEqual(["Anna Member", "ben"]);

    // ben's name falls back to the login in the refusal too.
    const again = await start("s-anna", { repoId: id.repo, plannerItemId: itemId });
    expect(again.statusCode).toBe(409);
    expect((again.json() as { linkedBy: string }).linkedBy).toBe("ben");
  });

  it("refuses viewers, other organisations' items, and a repository outside the item's organisation", async () => {
    const viewer = await start("s-vic", { repoId: id.repo, plannerItemId: id["Call back time"] });
    expect(viewer.statusCode).toBe(403);
    const foreign = await start("s-anna", { repoId: id.repo, plannerItemId: id["Globex secret"] });
    expect(foreign.statusCode).toBe(404);
    const garbage = await start("s-anna", { repoId: id.repo, plannerItemId: "not-an-id" });
    expect(garbage.statusCode).toBe(404);
    const crossRepo = await start("s-gus", { repoId: id.repo, plannerItemId: id["Globex secret"] });
    expect(crossRepo.statusCode).toBe(404);
    const newProduct = await start("s-anna", { newProduct: true, plannerItemId: id["Call back time"], replace: true });
    expect(newProduct.statusCode).toBe(400);
    expect((await itemRow(id["Globex secret"]!)).conversationId).toBeNull();
  });

  it("leaves a conversation without an item exactly as before", async () => {
    const res = await start("s-ben", { repoId: id.repo, kind: "investigate" });
    expect(res.statusCode).toBe(200);
    const conv = (await deps.dbh.db.select().from(shapeConversations).where(eq(shapeConversations.id, (res.json() as { id: string }).id)))[0]!;
    expect(conv).toMatchObject({ kind: "investigate", title: "New investigation", plannerItemId: null });
    const got = await app.inject({ method: "GET", url: `/api/shape/${conv.id}`, headers: headers("s-ben") });
    expect((got.json() as { conversation: { plannerItem: unknown } }).conversation.plannerItem).toBeNull();
  });
});

describe("the item as a conversation's starting context", () => {
  it("carries the item's title and its comments, oldest first, and no status lines", async () => {
    const text = await plannerGrounding(deps.dbh.db, id.acme!, id["Callback reminders"]!);
    expect(text).toContain("This conversation started from a planner item:");
    expect(text).toContain("Title: Callback reminders");
    expect(text).toContain("Kind: Idea. Priority: High. Area: Main.");
    expect(text.indexOf("16-Nov: asked by the sales team")).toBeGreaterThan(-1);
    expect(text.indexOf("16-Nov: asked by the sales team")).toBeLessThan(text.indexOf("17-Nov: wants SMS too"));
    expect(text).toContain("Started a Shape conversation");
    expect(text).not.toContain("Status: New → Shaping");
  });

  it("drops the oldest comments first when the log is too long, and is empty for another organisation", async () => {
    const short = await plannerGrounding(deps.dbh.db, id.acme!, id["Callback reminders"]!, 260);
    expect(short.length).toBeLessThanOrEqual(260);
    expect(short).toContain("Title: Callback reminders");
    expect(short).toContain("older ones left out");
    expect(short).not.toContain("16-Nov: asked by the sales team");
    const foreign = await plannerGrounding(deps.dbh.db, id.acme!, id["Globex secret"]!);
    expect(foreign).toBe("");
    const rows = await deps.dbh.db.select().from(plannerItems).where(and(eq(plannerItems.id, id["Globex secret"]!)));
    expect(rows).toHaveLength(1);
  });
});

/**
 * Status follows the linked work, the opening half (Task 7). Scenarios:
 * Opened as work, Status changes are logged (the automatic In progress move).
 */
describe("opening a planner item's conversation as work", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Fakes GitHub's create-issue call and records the bodies it was sent. */
  function fakeGitHub(number: number): Array<{ title: string; body: string }> {
    const sent: Array<{ title: string; body: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/repos/acme/beacon-api/issues")) sent.push(JSON.parse(String(init?.body)));
        return new Response(
          JSON.stringify({ number, html_url: `https://github.com/acme/beacon-api/issues/${number}`, node_id: `I${number}`, title: "x", state: "open", labels: [] }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }),
    );
    return sent;
  }

  async function itemWithConversation(title: string, sess = "s-anna") {
    const d = deps.dbh.db;
    const item = (
      await d
        .insert(plannerItems)
        .values({ orgId: id.acme!, area: "Main", title, kind: "idea", status: "new", reportedBy: "Internal", reportedOn: "2026-11-20" })
        .returning()
    )[0]!;
    await d.insert(plannerItemProjects).values({ itemId: item.id, projectId: id.beacon! });
    const res = await start(sess, { repoId: id.repo, plannerItemId: item.id });
    expect(res.statusCode).toBe(200);
    const convId = (res.json() as { id: string }).id;
    await d.update(shapeConversations).set({ spec: "Callers want an SMS before the callback." }).where(eq(shapeConversations.id, convId));
    return { itemId: item.id, convId };
  }

  it("records the issue, moves the item to In progress, and links the issue back (Opened as work)", async () => {
    const { itemId, convId } = await itemWithConversation("SMS [before] callback");
    const sent = fakeGitHub(310);
    const res = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers("s-anna"), payload: {} });
    expect(res.statusCode).toBe(200);

    expect(sent).toHaveLength(1);
    const origin = deps.cfg.PUBLIC_ORIGIN.replace(/\/+$/, "");
    expect(sent[0]!.body).toContain(`Planner item: [SMS \\[before\\] callback](${origin}/planner/${itemId})`);
    expect(sent[0]!.body.trim()).not.toBe("Approved");

    const item = await itemRow(itemId);
    expect(item).toMatchObject({ status: "in_progress", issueRepoId: id.repo, issueNumber: 310, issueUrl: "https://github.com/acme/beacon-api/issues/310", issueClosedSeenAt: null });
    const moves = (await logOf(itemId)).filter((c) => c.entry === "status");
    expect(moves.map((m) => [m.fromStatus, m.toStatus, m.authorName])).toEqual([
      ["new", "shaping", "Anna Member"],
      ["shaping", "in_progress", "Anna Member"],
    ]);
    expect(moves[1]!.body).toBe("Status: Shaping → In progress");

    // Everyone in the organisation sees the issue on the item.
    const asBen = await app.inject({ method: "GET", url: `/api/planner/${itemId}`, headers: headers("s-ben") });
    expect((asBen.json() as { item: { issue: unknown } }).item.issue).toMatchObject({ number: 310, url: "https://github.com/acme/beacon-api/issues/310" });
  });

  it("leaves the item alone when the conversation lost its link to a newer one", async () => {
    const { itemId, convId: oldConv } = await itemWithConversation("Replaced link");
    const replaced = await start("s-ben", { repoId: id.repo, plannerItemId: itemId, replace: true });
    expect(replaced.statusCode).toBe(200);
    const before = await itemRow(itemId);

    const sent = fakeGitHub(311);
    const res = await app.inject({ method: "POST", url: `/api/shape/${oldConv}/work`, headers: headers("s-anna"), payload: {} });
    expect(res.statusCode).toBe(200);
    expect(sent[0]!.body).not.toContain("Planner item:");
    expect(await itemRow(itemId)).toMatchObject({ status: before.status, issueNumber: null, issueUrl: null });
  });

  it("leaves the item alone when GitHub refuses the issue", async () => {
    const { itemId, convId } = await itemWithConversation("GitHub says no");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ message: "Server Error" }), { status: 500, headers: { "content-type": "application/json" } })),
    );
    const res = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers("s-anna"), payload: {} });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(await itemRow(itemId)).toMatchObject({ status: "shaping", issueNumber: null });
  });
});
