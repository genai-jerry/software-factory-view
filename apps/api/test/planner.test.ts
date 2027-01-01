import { randomBytes } from "node:crypto";
import { CredentialStore, encryptSecret, loadConfig } from "@console/core";
import { auditLog, memberships, orgs, plannerComments, plannerItemProjects, plannerItems, projectMembers, projects, sessions, shapeConversations, users } from "@console/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppDeps } from "../src/context.js";

/**
 * Planner API: list, add and edit items (openspec 210-compass-planner,
 * Task 2). Two organisations; acme has an owner, two members and a viewer,
 * globex has its own member. Scenarios: A member opens the planner, A viewer
 * opens the planner, Another organisation's items stay hidden, Closed items
 * are filtered out by default, Adding a bug, Title is required, Editing
 * another member's item. Task 3 adds: Adding a comment, Empty comment,
 * Closing by hand, Manual override, Status changes are logged, Member tries
 * to delete, Admin deletes an item.
 */

const MASTER_KEY = randomBytes(32).toString("base64");
let deps: AppDeps;
let app: Awaited<ReturnType<typeof buildApp>>;
const headers = (sess: string) => ({ cookie: `console_session=${sess}`, "x-console-csrf": "1", "content-type": "application/json" });
const id: Record<string, string> = {};
const uid: Record<string, string> = {};

type Item = { id: string; title: string; status: string; kind: string; priority: string; area: string; projects: Array<{ id: string; name: string }>; reportedBy: string; reportedOn: string; orgId: string };
type Row = Item & {
  sheetNumber: string | null;
  commentCount: number;
  commentLines: number;
  latestComment: { body: string; author: string; authorKind: string; createdAt: string } | null;
};
type Page = { orgs: Array<{ id: string; role: string }>; rows: Row[]; total: number; page: number; pageSize: number; areas: Array<{ area: string; count: number }>; reporters: string[] };
/** Every status, Closed included (the list hides Closed unless the filter names it). */
const ALL = "status=new&status=shaping&status=in_progress&status=needs_confirmation&status=closed";
const rowsOf = (res: { json: () => unknown }) => (res.json() as Page).rows;
const titles = (res: { json: () => unknown }) => rowsOf(res).map((r) => r.title);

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
  const owner = await mk(1, "olga", "Olga Owner");
  const anna = await mk(2, "anna", "Anna Member");
  const ben = await mk(3, "ben", null);
  const vic = await mk(4, "vic", "Vic Viewer");
  const gus = await mk(5, "gus", "Gus Globex");
  const ada = await mk(6, "ada", "Ada Admin");
  const acme = (await d.insert(orgs).values({ name: "acme" }).returning())[0]!;
  const globex = (await d.insert(orgs).values({ name: "globex" }).returning())[0]!;
  id.acme = acme.id;
  uid.owner = owner.id;
  uid.anna = anna.id;
  id.globex = globex.id;
  await d.insert(memberships).values([
    { orgId: acme.id, userId: owner.id, role: "owner" },
    { orgId: acme.id, userId: anna.id, role: "member" },
    { orgId: acme.id, userId: ben.id, role: "member" },
    { orgId: acme.id, userId: vic.id, role: "viewer" },
    { orgId: globex.id, userId: gus.id, role: "member" },
    { orgId: acme.id, userId: ada.id, role: "admin" },
  ]);
  const exp = new Date(Date.now() + 3600_000);
  await d.insert(sessions).values([
    { id: "s-owner", userId: owner.id, expiresAt: exp },
    { id: "s-anna", userId: anna.id, expiresAt: exp },
    { id: "s-ben", userId: ben.id, expiresAt: exp },
    { id: "s-vic", userId: vic.id, expiresAt: exp },
    { id: "s-gus", userId: gus.id, expiresAt: exp },
    { id: "s-ada", userId: ada.id, expiresAt: exp },
  ]);
  const beacon = (await d.insert(projects).values({ orgId: acme.id, name: "Beacon" }).returning())[0]!;
  const atlas = (await d.insert(projects).values({ orgId: acme.id, name: "Atlas" }).returning())[0]!;
  const gproj = (await d.insert(projects).values({ orgId: globex.id, name: "Globex app" }).returning())[0]!;
  id.beacon = beacon.id;
  id.atlas = atlas.id;
  id.gproj = gproj.id;

  // Seeded items, as an import or earlier adds would leave them.
  const seeded = await d
    .insert(plannerItems)
    .values([
      { orgId: acme.id, area: "Main", title: "Calls marked NotConnected", kind: "bug", priority: "high", status: "in_progress", reportedBy: "Internal", reportedOn: "2026-11-16" },
      { orgId: acme.id, area: "Main", title: "Urgent dialer fix", kind: "bug", priority: "urgent", status: "new", reportedBy: "Internal", reportedOn: "2026-11-10" },
      { orgId: acme.id, area: "Main", title: "Not interested prospect called", kind: "bug", priority: "high", status: "closed", reportedBy: "Uability", reportedOn: "2026-11-16" },
      { orgId: acme.id, area: "Queries", title: "Call back time", kind: "query", priority: "low", status: "new", reportedBy: "Internal", reportedOn: "2026-11-18" },
      { orgId: acme.id, area: "", title: "No-area idea", kind: "idea", priority: "medium", status: "shaping", reportedBy: "Internal", reportedOn: "2026-11-01" },
      { orgId: acme.id, area: "Main", title: "Atlas idea", kind: "idea", priority: "medium", status: "new", reportedBy: "Internal", reportedOn: "2026-11-02" },
      { orgId: acme.id, area: "", title: "Loose idea", kind: "idea", priority: "low", status: "needs_confirmation", reportedBy: "Internal", reportedOn: "2026-11-03" },
      { orgId: globex.id, area: "Main", title: "Globex secret", kind: "bug", priority: "urgent", status: "new", reportedBy: "Gus", reportedOn: "2026-11-20" },
    ])
    .returning({ id: plannerItems.id, title: plannerItems.title });
  for (const s of seeded) id[s.title] = s.id;
  const place = (projectId: string, names: string[]) => d.insert(plannerItemProjects).values(names.map((n) => ({ itemId: id[n]!, projectId })));
  await place(beacon.id, ["Calls marked NotConnected", "Urgent dialer fix", "Not interested prospect called", "Call back time", "No-area idea"]);
  await place(atlas.id, ["Atlas idea", "Loose idea"]);
  await place(gproj.id, ["Globex secret"]);
  // Anna, Ben and Vic are in both of acme's projects.
  await d.insert(projectMembers).values([
    ...[anna, ben, vic].flatMap((u) => [beacon, atlas].map((p) => ({ projectId: p.id, userId: u.id }))),
    { projectId: gproj.id, userId: gus.id },
  ]);
}, 60_000);

describe("listing the planner", () => {
  it("returns a member's open items as one page of rows, newest reported first, with areas and reporters", async () => {
    const res = await app.inject({ method: "GET", url: "/api/planner", headers: headers("s-anna") });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Page;
    expect(body.orgs).toEqual([{ id: id.acme, role: "member" }]);
    // Closed hidden by default; newest reported first.
    expect(body.rows.map((r) => r.title)).toEqual(["Call back time", "Calls marked NotConnected", "Urgent dialer fix", "Loose idea", "Atlas idea", "No-area idea"]);
    expect(body).toMatchObject({ total: 6, page: 1, pageSize: 50 });
    // Every area in scope, by name, "No area" last, each with its open count.
    expect(body.areas).toEqual([
      { area: "Main", count: 3 },
      { area: "Queries", count: 1 },
      { area: "", count: 2 },
    ]);
    expect(body.reporters).toEqual(["Internal", "Uability"]);
    expect(body.rows[1]).toMatchObject({
      kind: "bug",
      priority: "high",
      status: "in_progress",
      reportedBy: "Internal",
      reportedOn: "2026-11-16",
      projects: [{ id: id.beacon, name: "Beacon" }],
      area: "Main",
      sheetNumber: null,
      conversation: null,
      issue: null,
      commentCount: 0,
      commentLines: 0,
      latestComment: null,
    });
  });

  it("lists Closed only when the status filter names it, and accepts several statuses", async () => {
    const closed = await app.inject({ method: "GET", url: "/api/planner?status=closed", headers: headers("s-anna") });
    expect(closed.statusCode).toBe(200);
    expect(titles(closed)).toEqual(["Not interested prospect called"]);
    const two = await app.inject({ method: "GET", url: "/api/planner?status=new&status=closed", headers: headers("s-anna") });
    expect(titles(two)).toEqual(["Call back time", "Not interested prospect called", "Urgent dialer fix", "Atlas idea"]);
    expect((two.json() as Page).total).toBe(4);
    const all = await app.inject({ method: "GET", url: `/api/planner?${ALL}`, headers: headers("s-anna") });
    expect((all.json() as Page).total).toBe(7);
  });

  it("lists only In progress and Needs confirmation when the status filter picks those two (QA: the spec's exact pick)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/planner?status=in_progress&status=needs_confirmation", headers: headers("s-anna") });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Page;
    expect(body.rows.map((r) => r.title)).toEqual(["Calls marked NotConnected", "Loose idea"]);
    expect(body.rows.map((r) => r.status)).toEqual(["in_progress", "needs_confirmation"]);
    expect(body.total).toBe(2);
  });

  it("narrows by kind, priority, reporter and area", async () => {
    expect(titles(await app.inject({ method: "GET", url: "/api/planner?kind=idea", headers: headers("s-anna") }))).toEqual(["Loose idea", "Atlas idea", "No-area idea"]);
    expect(titles(await app.inject({ method: "GET", url: "/api/planner?priority=urgent&priority=low", headers: headers("s-anna") }))).toEqual([
      "Call back time",
      "Urgent dialer fix",
      "Loose idea",
    ]);
    expect(titles(await app.inject({ method: "GET", url: `/api/planner?by=Uability&${ALL}`, headers: headers("s-anna") }))).toEqual(["Not interested prospect called"]);
    expect(titles(await app.inject({ method: "GET", url: "/api/planner?area=Main", headers: headers("s-anna") }))).toEqual([
      "Calls marked NotConnected",
      "Urgent dialer fix",
      "Atlas idea",
    ]);
    // An empty area is the No area tab.
    expect(titles(await app.inject({ method: "GET", url: "/api/planner?area=", headers: headers("s-anna") }))).toEqual(["Loose idea", "No-area idea"]);
    // Filters combine.
    expect(titles(await app.inject({ method: "GET", url: "/api/planner?area=Main&kind=bug&priority=high", headers: headers("s-anna") }))).toEqual([
      "Calls marked NotConnected",
    ]);
  });

  it("counts each area tab under every filter but the tab itself, and keeps a tab whose count drops to 0", async () => {
    const res = await app.inject({ method: "GET", url: "/api/planner?kind=bug&area=Queries", headers: headers("s-anna") });
    const body = res.json() as Page;
    expect(body.rows).toEqual([]);
    expect(body.total).toBe(0);
    expect(body.areas).toEqual([
      { area: "Main", count: 2 },
      { area: "Queries", count: 0 },
      { area: "", count: 0 },
    ]);
    // The reporters list does not shrink as filters are picked.
    expect(body.reporters).toEqual(["Internal", "Uability"]);
  });

  it("filters by a reported-date range, each end included, and by either end alone", async () => {
    expect(titles(await app.inject({ method: "GET", url: "/api/planner?from=2026-11-10&to=2026-11-16", headers: headers("s-anna") }))).toEqual([
      "Calls marked NotConnected",
      "Urgent dialer fix",
    ]);
    expect(titles(await app.inject({ method: "GET", url: "/api/planner?from=2026-11-16", headers: headers("s-anna") }))).toEqual(["Call back time", "Calls marked NotConnected"]);
    expect(titles(await app.inject({ method: "GET", url: "/api/planner?to=2026-11-02", headers: headers("s-anna") }))).toEqual(["Atlas idea", "No-area idea"]);
  });

  it("refuses a bad parameter with a message that names it", async () => {
    const refused = async (q: string) => {
      const res = await app.inject({ method: "GET", url: `/api/planner?${q}`, headers: headers("s-anna") });
      expect(res.statusCode, q).toBe(400);
      return (res.json() as { error: string }).error;
    };
    for (const q of ["page=0", "page=abc", "page=1.5", "page=-2"]) expect(await refused(q)).toBe("page must be a whole number from 1");
    for (const q of ["status=done", "status=open", "status=all", "status=new&status=nope"]) {
      expect(await refused(q)).toBe("status must be new, shaping, in_progress, needs_confirmation or closed");
    }
    expect(await refused("kind=task")).toBe("kind must be idea, bug or query");
    expect(await refused("priority=critical")).toBe("priority must be urgent, high, medium or low");
    expect(await refused("from=2026-02-30")).toBe("from must be a date written YYYY-MM-DD");
    expect(await refused("to=15-Dec")).toBe("to must be a date written YYYY-MM-DD");
    expect(await refused("from=2026-11-20&to=2026-11-10")).toBe("from must be on or before to");
    expect(await refused(`by=${"x".repeat(201)}`)).toBe("by is longer than 200 characters");
    expect(await refused(`area=${"x".repeat(201)}`)).toBe("area is longer than 200 characters");
  });

  it("ignores the old sort parameter", async () => {
    const res = await app.inject({ method: "GET", url: "/api/planner?sort=priority", headers: headers("s-anna") });
    expect(res.statusCode).toBe(200);
    expect(titles(res)[0]).toBe("Call back time");
  });

  it("lets a viewer read the same list", async () => {
    const res = await app.inject({ method: "GET", url: "/api/planner", headers: headers("s-vic") });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Page;
    expect(body.orgs).toEqual([{ id: id.acme, role: "viewer" }]);
    expect(body.rows.map((r) => r.title)).toContain("Urgent dialer fix");
  });

  it("never returns another organisation's items", async () => {
    const acme = await app.inject({ method: "GET", url: `/api/planner?${ALL}`, headers: headers("s-owner") });
    expect(titles(acme)).not.toContain("Globex secret");
    expect((acme.json() as Page).reporters).not.toContain("Gus");
    const globex = await app.inject({ method: "GET", url: `/api/planner?${ALL}`, headers: headers("s-gus") });
    expect(titles(globex)).toEqual(["Globex secret"]);
    expect((globex.json() as Page).areas).toEqual([{ area: "Main", count: 1 }]);
    // Asking for the other organisation by id finds nothing.
    const asked = await app.inject({ method: "GET", url: `/api/planner?orgId=${id.globex}`, headers: headers("s-anna") });
    expect(asked.statusCode).toBe(404);
    // Reading or editing its item by id answers 404, never 403.
    expect((await app.inject({ method: "GET", url: `/api/planner/${id["Globex secret"]}`, headers: headers("s-anna") })).statusCode).toBe(404);
    const patch = await app.inject({ method: "PATCH", url: `/api/planner/${id["Globex secret"]}`, headers: headers("s-owner"), payload: { title: "taken" } });
    expect(patch.statusCode).toBe(404);
    const row = (await deps.dbh.db.select().from(plannerItems).where(eq(plannerItems.id, id["Globex secret"]!)))[0]!;
    expect(row.title).toBe("Globex secret");
  });

  it("matches nothing of another organisation when a shared address carries its area or reporter", async () => {
    // Globex's reporter, asked for by an acme member: no rows, no error.
    const byGus = await app.inject({ method: "GET", url: `/api/planner?by=Gus&${ALL}`, headers: headers("s-anna") });
    expect(byGus.statusCode).toBe(200);
    expect((byGus.json() as Page).total).toBe(0);
    // The same address opened by a Globex member scopes to Globex.
    const sharedMain = "/api/planner?area=Main&kind=bug";
    expect(titles(await app.inject({ method: "GET", url: sharedMain, headers: headers("s-gus") }))).toEqual(["Globex secret"]);
    expect(titles(await app.inject({ method: "GET", url: sharedMain, headers: headers("s-anna") }))).toEqual(["Calls marked NotConnected", "Urgent dialer fix"]);
    // Acme's reporter and area names, asked for by a Globex member, find nothing of acme.
    expect((await app.inject({ method: "GET", url: "/api/planner?by=Internal", headers: headers("s-gus") })).json()).toMatchObject({ total: 0, rows: [] });
    expect((await app.inject({ method: "GET", url: "/api/planner?area=Queries", headers: headers("s-gus") })).json()).toMatchObject({ total: 0, rows: [] });
  });

  it("requires a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/planner" })).statusCode).toBe(401);
  });
});

describe("pages and the Comments cell", () => {
  const sess = "s-ivy";
  let first = "";

  beforeAll(async () => {
    const d = deps.dbh.db;
    const ivy = (await d.insert(users).values({ ghUserId: 7, login: "ivy", name: "Ivy Initech", encryptedOauthToken: encryptSecret("t", MASTER_KEY) }).returning())[0]!;
    const initech = (await d.insert(orgs).values({ name: "initech" }).returning())[0]!;
    await d.insert(memberships).values({ orgId: initech.id, userId: ivy.id, role: "admin" });
    await d.insert(sessions).values({ id: sess, userId: ivy.id, expiresAt: new Date(Date.now() + 3600_000) });
    // 60 open items, one a day from 2026-01-01, so item 60 is the newest.
    const base = Date.UTC(2026, 0, 1);
    const values = Array.from({ length: 60 }, (_, i) => ({
      orgId: initech.id,
      area: "Ops",
      title: `Item ${String(i + 1).padStart(2, "0")}`,
      kind: "bug" as const,
      priority: "medium" as const,
      status: "new" as const,
      reportedBy: "Ivy",
      reportedOn: new Date(base + i * 86_400_000).toISOString().slice(0, 10),
      createdAt: new Date(base + i * 1000),
    }));
    // Two items reported on the same day: the newer created comes first.
    values.push(
      { ...values[59]!, title: "Same day, older", createdAt: new Date(base + 100_000) },
      { ...values[59]!, title: "Same day, newer", createdAt: new Date(base + 200_000) },
    );
    const inserted = await d.insert(plannerItems).values(values).returning({ id: plannerItems.id, title: plannerItems.title });
    first = inserted.find((r) => r.title === "Same day, newer")!.id;
    const t = (s: number) => new Date(base + s * 1000);
    await d.insert(plannerComments).values([
      { orgId: initech.id, itemId: first, entry: "comment", authorKind: "import", authorName: "Sheet import", body: "15-Dec: from the sheet", ordinal: 0, createdAt: t(10) },
      { orgId: initech.id, itemId: first, entry: "comment", authorKind: "person", authorUserId: ivy.id, authorName: "Ivy Initech", body: "Newest comment", ordinal: 0, createdAt: t(20) },
      // A status line is history, not a comment: newer, but not the cell's line.
      { orgId: initech.id, itemId: first, entry: "status", authorKind: "person", authorUserId: ivy.id, authorName: "Ivy Initech", body: "Status: New → Shaping", fromStatus: "new", toStatus: "shaping", ordinal: 0, createdAt: t(30) },
    ]);
  });

  it("answers 50 rows a page with the total, then the rest, newest reported then newest created first", async () => {
    const one = (await app.inject({ method: "GET", url: "/api/planner", headers: headers(sess) })).json() as Page;
    expect(one).toMatchObject({ total: 62, page: 1, pageSize: 50 });
    expect(one.rows).toHaveLength(50);
    expect(one.rows.slice(0, 4).map((r) => r.title)).toEqual(["Same day, newer", "Same day, older", "Item 60", "Item 59"]);
    expect(one.areas).toEqual([{ area: "Ops", count: 62 }]);
    const two = (await app.inject({ method: "GET", url: "/api/planner?page=2", headers: headers(sess) })).json() as Page;
    expect(two).toMatchObject({ total: 62, page: 2 });
    expect(two.rows.map((r) => r.title)).toEqual(Array.from({ length: 12 }, (_, i) => `Item ${String(12 - i).padStart(2, "0")}`));
    const seen = new Set([...one.rows, ...two.rows].map((r) => r.id));
    expect(seen.size).toBe(62);
  });

  it("answers an empty page past the last one, with the real total", async () => {
    const res = await app.inject({ method: "GET", url: "/api/planner?page=9", headers: headers(sess) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ rows: [], total: 62, page: 9 });
  });

  it("carries the newest comment and the count of comments, leaving status lines out", async () => {
    const row = ((await app.inject({ method: "GET", url: "/api/planner", headers: headers(sess) })).json() as Page).rows[0]!;
    expect(row.id).toBe(first);
    expect(row.commentLines).toBe(2);
    // Every log entry still counts for the panel.
    expect(row.commentCount).toBe(3);
    expect(row.latestComment).toEqual({ body: "Newest comment", author: "Ivy Initech", authorKind: "person", createdAt: new Date(Date.UTC(2026, 0, 1) + 20_000).toISOString() });
  });
});

describe("text search over titles and comments", () => {
  // Spec scenario: Text search (openspec 252-planner-spreadsheet-grid, Task 2).
  const sess = "s-wes";
  const sid: Record<string, string> = {};
  const search = async (q: string, extra = "", who = sess) => {
    const res = await app.inject({ method: "GET", url: `/api/planner?q=${encodeURIComponent(q)}${extra}`, headers: headers(who) });
    expect(res.statusCode, q).toBe(200);
    return res.json() as Page;
  };

  beforeAll(async () => {
    const d = deps.dbh.db;
    const wes = (await d.insert(users).values({ ghUserId: 8, login: "wes", name: "Wes Wayne", encryptedOauthToken: encryptSecret("t", MASTER_KEY) }).returning())[0]!;
    const wayne = (await d.insert(orgs).values({ name: "wayne" }).returning())[0]!;
    const stark = (await d.insert(orgs).values({ name: "stark" }).returning())[0]!;
    const tony = (await d.insert(users).values({ ghUserId: 9, login: "tony", name: "Tony Stark", encryptedOauthToken: encryptSecret("t", MASTER_KEY) }).returning())[0]!;
    await d.insert(memberships).values([
      { orgId: wayne.id, userId: wes.id, role: "admin" },
      { orgId: stark.id, userId: tony.id, role: "admin" },
    ]);
    const exp = new Date(Date.now() + 3600_000);
    await d.insert(sessions).values([
      { id: sess, userId: wes.id, expiresAt: exp },
      { id: "s-tony", userId: tony.id, expiresAt: exp },
    ]);
    const base = { kind: "bug" as const, priority: "high" as const, status: "new" as const, reportedBy: "Learnathon" };
    const items = await d
      .insert(plannerItems)
      .values([
        { ...base, orgId: wayne.id, area: "Main", title: "WhatsApp msg - no reply msg is not being sent", reportedOn: "2026-12-15" },
        { ...base, orgId: wayne.id, area: "Main", title: "Zoho Calendar Integration", reportedOn: "2026-12-14" },
        { ...base, orgId: wayne.id, area: "Leads", title: "WA follow up not working", reportedOn: "2026-12-26" },
        { ...base, orgId: wayne.id, area: "Leads", title: "Dates revert to last 7 days", reportedOn: "2026-12-23" },
        { ...base, orgId: wayne.id, area: "Main", title: "Discount is 100% off", reportedOn: "2026-12-10" },
        { ...base, orgId: wayne.id, area: "Main", title: "Rename lead_status column", reportedOn: "2026-12-09" },
        { ...base, orgId: wayne.id, area: "Main", title: "Closed whatsapp item", status: "closed", reportedOn: "2026-12-01" },
        { ...base, orgId: stark.id, area: "Main", title: "Stark WhatsApp secret", reportedOn: "2026-12-20" },
      ])
      .returning({ id: plannerItems.id, title: plannerItems.title, orgId: plannerItems.orgId });
    for (const it of items) sid[it.title] = it.id;
    const c = (title: string, entry: "comment" | "status", body: string, ordinal = 0) => ({
      orgId: items.find((i) => i.title === title)!.orgId,
      itemId: sid[title]!,
      entry,
      authorKind: "import" as const,
      authorName: "Sheet import",
      body,
      ordinal,
      ...(entry === "status" ? { fromStatus: "new" as const, toStatus: "shaping" as const } : {}),
    });
    await d.insert(plannerComments).values([
      // A match in a comment only: the title says nothing of WhatsApp.
      c("Zoho Calendar Integration", "comment", "15-Dec: the WHATSAPP reminder is sent twice"),
      // A match in a status line only: history, not a comment, so no match.
      c("Dates revert to last 7 days", "status", "Status: New → Shaping (whatsapp)"),
      c("Dates revert to last 7 days", "comment", "23-Dec: dates chosen change", 1),
      // Another organisation's comment never matches a wayne search.
      c("Stark WhatsApp secret", "comment", "whatsapp too"),
    ]);
  });

  it("matches the title or any comment, ignoring case, and leaves status lines out", async () => {
    const page = await search("WhatsApp");
    expect(page.rows.map((r) => r.title)).toEqual(["WhatsApp msg - no reply msg is not being sent", "Zoho Calendar Integration"]);
    expect(page.total).toBe(2);
    expect((await search("whatsapp")).total).toBe(2);
    // A title match only, and a part of a word.
    expect((await search("FOLLOW UP")).rows.map((r) => r.title)).toEqual(["WA follow up not working"]);
    expect((await search("calend")).rows.map((r) => r.title)).toEqual(["Zoho Calendar Integration"]);
    // A comment match only.
    expect((await search("chosen")).rows.map((r) => r.title)).toEqual(["Dates revert to last 7 days"]);
  });

  it("searches % and _ literally", async () => {
    expect((await search("100%")).rows.map((r) => r.title)).toEqual(["Discount is 100% off"]);
    expect((await search("%")).rows.map((r) => r.title)).toEqual(["Discount is 100% off"]);
    expect((await search("lead_status")).rows.map((r) => r.title)).toEqual(["Rename lead_status column"]);
    // `_` would match any one character if it were not escaped.
    expect((await search("lead status")).total).toBe(0);
    expect((await search("\\")).total).toBe(0);
  });

  it("runs with the other filters, and the total and area counts follow the term", async () => {
    const page = await search("whatsapp", "&area=Main");
    expect(page.total).toBe(2);
    expect(page.areas).toEqual([
      { area: "Leads", count: 0 },
      { area: "Main", count: 2 },
    ]);
    // Closed stays hidden unless the status filter names it.
    expect((await search("whatsapp", `&${ALL}`)).rows.map((r) => r.title)).toContain("Closed whatsapp item");
    expect((await search("whatsapp", "&area=Leads")).rows).toEqual([]);
    expect((await search("whatsapp", "&kind=idea")).total).toBe(0);
  });

  it("treats a blank term as no term", async () => {
    const none = (await app.inject({ method: "GET", url: "/api/planner", headers: headers(sess) })).json() as Page;
    expect(none.total).toBe(6);
    for (const q of ["", "   "]) {
      const page = await search(q);
      expect(page.total, JSON.stringify(q)).toBe(6);
      expect(page.areas).toEqual(none.areas);
    }
    // Surrounding spaces are trimmed off a real term.
    expect((await search("  calendar  ")).total).toBe(1);
  });

  it("refuses a term over 200 characters with a message", async () => {
    const res = await app.inject({ method: "GET", url: `/api/planner?q=${"x".repeat(201)}`, headers: headers(sess) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "the search is longer than 200 characters" });
    expect((await search("x".repeat(200))).total).toBe(0);
  });

  it("never matches across organisations", async () => {
    expect((await search("whatsapp")).rows.map((r) => r.title)).not.toContain("Stark WhatsApp secret");
    const stark = await search("whatsapp", "", "s-tony");
    expect(stark.rows.map((r) => r.title)).toEqual(["Stark WhatsApp secret"]);
    // Wayne's comment text, searched for by stark, finds nothing.
    expect((await search("reminder", "", "s-tony")).total).toBe(0);
  });
});

describe("reading one item", () => {
  it("returns the item, an empty log and the caller's role", async () => {
    const res = await app.inject({ method: "GET", url: `/api/planner/${id["Atlas idea"]}`, headers: headers("s-vic") });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ item: { title: "Atlas idea", projects: [{ id: id.atlas, name: "Atlas" }] }, comments: [], role: "viewer" });
  });

  it("answers 404 for a malformed id", async () => {
    expect((await app.inject({ method: "GET", url: "/api/planner/not-a-uuid", headers: headers("s-anna") })).statusCode).toBe(404);
  });
});

describe("adding an item", () => {
  it("adds a bug as New, reported by the person, dated today", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/planner",
      headers: headers("s-anna"),
      payload: { title: "  Callback time not followed  ", kind: "bug", priority: "high", projectIds: [id.beacon], area: "Main" },
    });
    expect(res.statusCode).toBe(201);
    const item = (res.json() as { item: Item }).item;
    expect(item).toMatchObject({
      title: "Callback time not followed",
      kind: "bug",
      priority: "high",
      status: "new",
      reportedBy: "Anna Member",
      reportedOn: new Date().toISOString().slice(0, 10),
      projects: [{ id: id.beacon, name: "Beacon" }],
      area: "Main",
      orgId: id.acme,
    });
    const list = await app.inject({ method: "GET", url: "/api/planner", headers: headers("s-owner") });
    expect(titles(list)).toContain("Callback time not followed");
  });

  it("defaults priority to Medium, with no area, and falls back to the login", async () => {
    const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-ben"), payload: { title: "Plain idea", kind: "idea", projectIds: [id.beacon] } });
    expect(res.statusCode).toBe(201);
    expect((res.json() as { item: Item }).item).toMatchObject({ priority: "medium", area: "", reportedBy: "ben", orgId: id.acme });
  });

  it("refuses an empty title with the message that it is required", async () => {
    for (const title of ["", "   ", undefined]) {
      const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title, kind: "bug" } });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: "the title is required" });
    }
    const rows = await deps.dbh.db.select().from(plannerItems).where(eq(plannerItems.title, ""));
    expect(rows).toHaveLength(0);
  });

  it("refuses an unknown kind or priority", async () => {
    expect((await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title: "x", kind: "task" } })).statusCode).toBe(400);
    expect(
      (await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title: "x", kind: "bug", priority: "p1" } })).statusCode,
    ).toBe(400);
  });

  it("refuses a project of another organisation", async () => {
    const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title: "x", kind: "bug", projectIds: [id.gproj] } });
    expect(res.statusCode).toBe(404);
    // Nor beside one of their own: the whole add is refused.
    const mixed = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title: "x", kind: "bug", projectIds: [id.beacon, id.gproj] } });
    expect(mixed.statusCode).toBe(404);
  });

  it("refuses a viewer's add, and adds nothing", async () => {
    const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-vic"), payload: { title: "Viewer idea", kind: "idea", projectIds: [id.beacon] } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "viewers can read the planner but not change it" });
    const rows = await deps.dbh.db.select().from(plannerItems).where(eq(plannerItems.title, "Viewer idea"));
    expect(rows).toHaveLength(0);
  });

  it("needs the CSRF header", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/planner",
      headers: { cookie: "console_session=s-anna", "content-type": "application/json" },
      payload: { title: "x", kind: "bug" },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("the next planner number (epic #252, design D4)", () => {
  const add = async (title: string, area: string, sess = "s-anna") => {
    const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers(sess), payload: { title, kind: "idea", projectIds: [id.beacon], area } });
    expect(res.statusCode).toBe(201);
    return (res.json() as { item: Row }).item;
  };

  it("takes the next number after the highest whole number in the area, skipping numbers that are not whole", async () => {
    const d = deps.dbh.db;
    await d.insert(plannerItems).values([
      { orgId: id.acme!, area: "Numbered", title: "Sheet row 97", kind: "bug", priority: "high", status: "closed", reportedBy: "Learnathon", reportedOn: "2026-12-26", sheetNumber: "97" },
      { orgId: id.acme!, area: "Numbered", title: "Sheet row 9", kind: "bug", priority: "high", status: "new", reportedBy: "Learnathon", reportedOn: "2026-12-01", sheetNumber: "9" },
      { orgId: id.acme!, area: "Numbered", title: "Sheet row 120a", kind: "bug", priority: "low", status: "new", reportedBy: "Learnathon", reportedOn: "2026-12-02", sheetNumber: "120a" },
      // Another organisation's higher number in an area of the same name is never read.
      { orgId: id.globex!, area: "Numbered", title: "Globex row 500", kind: "bug", priority: "low", status: "new", reportedBy: "Gus", reportedOn: "2026-12-02", sheetNumber: "500" },
    ]);
    const first = await add("Typed into the grid", "Numbered");
    expect(first).toMatchObject({ sheetNumber: "98", kind: "idea", priority: "medium", status: "new", area: "Numbered", reportedBy: "Anna Member" });
    expect((await add("And another", "Numbered", "s-ben")).sheetNumber).toBe("99");
  });

  it("counts each area on its own and starts an empty area at 1", async () => {
    expect((await add("First of its area", "Fresh area")).sheetNumber).toBe("1");
    expect((await add("Second of its area", "Fresh area")).sheetNumber).toBe("2");
    expect((await add("Numbered still counts on", "Numbered")).sheetNumber).toBe("100");
  });
});

describe("editing an item", () => {
  it("lets a member edit an item another member reported", async () => {
    const added = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title: "Anna's idea", kind: "idea", projectIds: [id.beacon], area: "Main" } });
    const itemId = (added.json() as { item: Item }).item.id;
    const res = await app.inject({
      method: "PATCH",
      url: `/api/planner/${itemId}`,
      headers: headers("s-ben"),
      payload: { title: "Ben's better wording", kind: "query", priority: "urgent", projectIds: [id.atlas], area: "Queries" },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { item: Item }).item).toMatchObject({
      title: "Ben's better wording",
      kind: "query",
      priority: "urgent",
      projects: [{ id: id.atlas, name: "Atlas" }],
      area: "Queries",
      reportedBy: "Anna Member",
      status: "new",
    });
    // "Shown to everyone": the reporter and a viewer see the edit in their own list.
    for (const sess of ["s-anna", "s-vic"]) {
      const list = await app.inject({ method: "GET", url: "/api/planner", headers: headers(sess) });
      const seen = rowsOf(list).find((i) => i.id === itemId);
      expect(seen).toMatchObject({ title: "Ben's better wording", priority: "urgent", projects: [{ id: id.atlas, name: "Atlas" }], area: "Queries", reportedBy: "Anna Member" });
    }
    const cleared =await app.inject({ method: "PATCH", url: `/api/planner/${itemId}`, headers: headers("s-owner"), payload: { area: null } });
    expect((cleared.json() as { item: Item }).item).toMatchObject({ projects: [{ id: id.atlas, name: "Atlas" }], area: "" });
    const none = await app.inject({ method: "PATCH", url: `/api/planner/${itemId}`, headers: headers("s-owner"), payload: { projectIds: [] } });
    expect(none.statusCode).toBe(400);
    expect(none.json()).toEqual({ error: "pick at least one project" });
  });

  it("refuses an empty title on edit", async () => {
    const res = await app.inject({ method: "PATCH", url: `/api/planner/${id["Atlas idea"]}`, headers: headers("s-anna"), payload: { title: " " } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "the title is required" });
  });

  it("does not change the status through edit", async () => {
    const res = await app.inject({ method: "PATCH", url: `/api/planner/${id["Atlas idea"]}`, headers: headers("s-anna"), payload: { status: "closed" } });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { item: Item }).item.status).toBe("new");
  });

  it("refuses a viewer's edit and leaves the item as it was", async () => {
    const res = await app.inject({ method: "PATCH", url: `/api/planner/${id["Atlas idea"]}`, headers: headers("s-vic"), payload: { title: "Viewer edit" } });
    expect(res.statusCode).toBe(403);
    const row = (await deps.dbh.db.select().from(plannerItems).where(eq(plannerItems.id, id["Atlas idea"]!)))[0]!;
    expect(row.title).toBe("Atlas idea");
  });

  it("refuses moving an item to another organisation's project", async () => {
    const res = await app.inject({ method: "PATCH", url: `/api/planner/${id["Atlas idea"]}`, headers: headers("s-owner"), payload: { projectIds: [id.gproj] } });
    expect(res.statusCode).toBe(404);
  });
});

/**
 * CSV import of a sheet tab (Task 9). Scenarios: Admin imports a sheet tab,
 * Unknown status, Comments cell becomes the log, Unreadable rows are reported,
 * Missing title column, Existing items are kept, Member tries to import.
 */
describe("importing a sheet tab", () => {
  const SHEET = [
    "I No,Reported Issue,Reported By,Reported Date,Priority,Status,Comments",
    '20,Imported: calls marked NotConnected,Internal,16-Nov-2026,High,Closed,"16-Nov: first line\n17-Nov: second line"',
    "21,Imported: callback time,Uability,18-Nov-2026,Low,InProgress,",
    "22,Imported: parked thing,Internal,19-Nov-2026,Medium,Parked,",
    ",,Internal,19-Nov-2026,High,New,",
    "24,Imported: bad date,Internal,31-Feb-2026,High,New,",
  ].join("\n");

  const acmeRows = async () =>
    (await deps.dbh.db.select().from(plannerItems).where(eq(plannerItems.orgId, id.acme!)).orderBy(asc(plannerItems.title))).map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      priority: r.priority,
      updatedAt: r.updatedAt.toISOString(),
    }));

  it("refuses a member's and a viewer's import, and adds nothing", async () => {
    const before = await acmeRows();
    for (const sess of ["s-anna", "s-vic"]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/planner/import",
        headers: headers(sess),
        payload: { csv: SHEET, projectIds: [id.beacon], area: "Main", kind: "bug" },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "only an admin or owner can do this" });
    }
    expect(await acmeRows()).toEqual(before);
  });

  it("names the missing title column and adds nothing", async () => {
    const before = await acmeRows();
    const res = await app.inject({
      method: "POST",
      url: "/api/planner/import",
      headers: headers("s-owner"),
      payload: { csv: "Issue,Reported Date\nA,16-Nov-2026", projectIds: [id.beacon], area: "Main", kind: "bug" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'the file has no "Reported Issue" column' });
    expect(await acmeRows()).toEqual(before);
  });

  it("refuses a missing area, a bad kind and another organisation's project", async () => {
    const send = (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/api/planner/import", headers: headers("s-owner"), payload: { csv: SHEET, ...payload } });
    expect((await send({ projectIds: [id.beacon], kind: "bug" })).statusCode).toBe(400);
    expect((await send({ projectIds: [id.beacon], area: "Main", kind: "task" })).statusCode).toBe(400);
    expect((await send({ projectIds: [id.gproj], area: "Main", kind: "bug" })).statusCode).toBe(404);
  });

  it("adds the readable rows beside the existing items and reports the rest", async () => {
    const before = await acmeRows();
    const res = await app.inject({
      method: "POST",
      url: "/api/planner/import",
      headers: headers("s-owner"),
      payload: { csv: SHEET, projectIds: [id.beacon], area: "Main", kind: "bug" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      added: 3,
      skipped: [
        { row: 5, reason: "no title" },
        { row: 6, reason: 'unreadable date "31-Feb-2026"' },
      ],
      notes: [{ row: 4, note: 'status "Parked" read as New' }],
      // An I No file with no Done row has nothing to say about the whole file.
      summary: [],
    });

    // Existing items are unchanged; the imported rows sit beside them.
    const after = await acmeRows();
    const beforeIds = new Set(before.map((r) => r.id));
    expect(after.filter((r) => beforeIds.has(r.id))).toEqual(before);
    expect(after.length).toBe(before.length + 3);

    const imported = await deps.dbh.db
      .select()
      .from(plannerItems)
      .where(and(eq(plannerItems.orgId, id.acme!), eq(plannerItems.sheetNumber, "20")));
    expect(imported).toHaveLength(1);
    const it0 = imported[0]!;
    expect(await deps.dbh.db.select().from(plannerItemProjects).where(eq(plannerItemProjects.itemId, it0.id))).toEqual([{ itemId: it0.id, projectId: id.beacon }]);
    expect([it0.title, it0.area, it0.kind, it0.priority, it0.status, it0.reportedBy, it0.reportedOn, it0.reportedByUserId]).toEqual([
      "Imported: calls marked NotConnected",
      "Main",
      "bug",
      "high",
      "closed",
      "Internal",
      "2026-11-16",
      null,
    ]);
    const log = await deps.dbh.db
      .select()
      .from(plannerComments)
      .where(eq(plannerComments.itemId, it0.id))
      .orderBy(asc(plannerComments.createdAt), asc(plannerComments.ordinal));
    expect(log.map((c) => [c.entry, c.authorKind, c.authorName, c.body])).toEqual([
      ["comment", "import", "Sheet import", "16-Nov: first line"],
      ["comment", "import", "Sheet import", "17-Nov: second line"],
    ]);

    // InProgress reads as In progress; the list shows the imported items.
    const list = await app.inject({ method: "GET", url: `/api/planner?${ALL}`, headers: headers("s-anna") });
    const all = rowsOf(list);
    expect(all.find((i) => i.title === "Imported: callback time")?.status).toBe("in_progress");
    expect(all.find((i) => i.title === "Imported: calls marked NotConnected")).toMatchObject({ projects: [{ id: id.beacon, name: "Beacon" }], area: "Main" });

    const audit = await deps.dbh.db.select().from(auditLog).where(and(eq(auditLog.orgId, id.acme!), eq(auditLog.action, "planner.import")));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload).toMatchObject({ added: 3 });
  });

  it("adds the rows again when the same file is imported twice", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/planner/import",
      headers: headers("s-owner"),
      payload: { csv: SHEET, projectIds: [id.beacon], area: "Main", kind: "bug" },
    });
    expect(res.statusCode).toBe(200);
    const twenty = await deps.dbh.db
      .select()
      .from(plannerItems)
      .where(and(eq(plannerItems.orgId, id.acme!), eq(plannerItems.sheetNumber, "20")));
    expect(twenty).toHaveLength(2);
  });

  it("imports the sheet of image 1 on epic 252: Sl No kept, Done as Closed, Next Steps not stored", async () => {
    const today = [
      "Sl No,Reported Issue,Next Steps,Reported By,Reported Date,Priority,Status,Comments",
      "78,Imported: Zoho Calendar Integration,Implement,Learnathon,14-Dec-2026,High,Done,",
      "82,Imported: No reply msg not sent,Implement,Learnathon,15-Dec-2026,High,Closed,15-Dec: seems like a bug",
      "92,Imported: dates revert to last 7 days,Implement,Learnathon,23-Dec-2026,Medium,Done,23-Dec: dates change",
    ].join("\n");
    const res = await app.inject({
      method: "POST",
      url: "/api/planner/import",
      headers: headers("s-owner"),
      payload: { csv: today, projectIds: [id.beacon], area: "Sheet today", kind: "bug" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ added: 3, skipped: [], notes: [], summary: ['2 rows with status "Done" were read as Closed'] });

    const rows = await deps.dbh.db
      .select()
      .from(plannerItems)
      .where(and(eq(plannerItems.orgId, id.acme!), eq(plannerItems.area, "Sheet today")))
      .orderBy(asc(plannerItems.sheetNumber));
    expect(rows.map((r) => [r.sheetNumber, r.status, r.reportedOn])).toEqual([
      ["78", "closed", "2026-12-14"],
      ["82", "closed", "2026-12-15"],
      ["92", "closed", "2026-12-23"],
    ]);
    const log = await deps.dbh.db.select().from(plannerComments).where(inArray(plannerComments.itemId, rows.map((r) => r.id)));
    expect(log.map((c) => c.body).sort()).toEqual(["15-Dec: seems like a bug", "23-Dec: dates change"]);
  });

  it("needs the CSRF header", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/planner/import",
      headers: { cookie: "console_session=s-owner", "content-type": "application/json" },
      payload: { csv: SHEET, projectIds: [id.beacon], area: "Main", kind: "bug" },
    });
    expect(res.statusCode).toBe(403);
  });
});

type Comment = { id: string; entry: string; authorKind: string; author: string; body: string; fromStatus: string | null; toStatus: string | null; createdAt: string };
// A DELETE carries no body, so no JSON content type (as apps/web/src/api.ts sends it).
const delHeaders = (sess: string) => ({ cookie: `console_session=${sess}`, "x-console-csrf": "1" });
const readItem = async (itemId: string, sess = "s-anna") =>
  (await app.inject({ method: "GET", url: `/api/planner/${itemId}`, headers: headers(sess) })).json() as { item: Item; comments: Comment[]; role: string };
const addItem = async (title: string) => {
  const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title, kind: "idea", projectIds: [id.beacon], area: "Main" } });
  expect(res.statusCode).toBe(201);
  return (res.json() as { item: Item }).item.id;
};

describe("the comment log", () => {
  it("stores a comment with its author and date and lists the log oldest first", async () => {
    const itemId = await addItem("Comment target");
    const first = await app.inject({ method: "POST", url: `/api/planner/${itemId}/comments`, headers: headers("s-anna"), payload: { body: "  Seen again on Monday  " } });
    expect(first.statusCode).toBe(201);
    const c = (first.json() as { comment: Comment }).comment;
    expect(c).toMatchObject({ entry: "comment", authorKind: "person", author: "Anna Member", body: "Seen again on Monday" });
    expect(Number.isNaN(Date.parse(c.createdAt))).toBe(false);
    await app.inject({ method: "POST", url: `/api/planner/${itemId}/comments`, headers: headers("s-ben"), payload: { body: "Still there" } });

    const read = await readItem(itemId);
    expect(read.comments.map((x) => [x.author, x.body])).toEqual([
      ["Anna Member", "Seen again on Monday"],
      ["ben", "Still there"],
    ]);
    expect(read.item.commentCount).toBe(2);
  });

  it("adds nothing for an empty comment", async () => {
    const itemId = await addItem("Empty comment target");
    for (const body of ["", "   \n ", undefined]) {
      const res = await app.inject({ method: "POST", url: `/api/planner/${itemId}/comments`, headers: headers("s-anna"), payload: body === undefined ? {} : { body } });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: "write a comment first" });
    }
    expect((await readItem(itemId)).comments).toEqual([]);
  });

  it("refuses a viewer's comment", async () => {
    const itemId = await addItem("Viewer comment target");
    const res = await app.inject({ method: "POST", url: `/api/planner/${itemId}/comments`, headers: headers("s-vic"), payload: { body: "hello" } });
    expect(res.statusCode).toBe(403);
    expect((await readItem(itemId)).comments).toEqual([]);
  });

  it("hides another organisation's item", async () => {
    const res = await app.inject({ method: "POST", url: `/api/planner/${id["Globex secret"]}/comments`, headers: headers("s-anna"), payload: { body: "peek" } });
    expect(res.statusCode).toBe(404);
  });
});

describe("status by hand", () => {
  it("closes an item by hand, logs who did it, and drops it from the default list", async () => {
    const itemId = await addItem("Close me by hand");
    const res = await app.inject({ method: "POST", url: `/api/planner/${itemId}/status`, headers: headers("s-anna"), payload: { status: "closed" } });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { item: Item }).item.status).toBe("closed");

    const log = (await readItem(itemId)).comments;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ entry: "status", authorKind: "person", author: "Anna Member", fromStatus: "new", toStatus: "closed", body: "Status: New → Closed" });
    const row = (await deps.dbh.db.select().from(plannerComments).where(eq(plannerComments.itemId, itemId)))[0]!;
    expect(row.authorUserId).toBe(uid.anna);

    const list = await app.inject({ method: "GET", url: "/api/planner", headers: headers("s-anna") });
    expect(titles(list)).not.toContain("Close me by hand");
  });

  it("closes an item in Needs confirmation by hand (QA: the spec's exact starting status)", async () => {
    const itemId = await addItem("Confirm then close");
    const toConfirm = await app.inject({ method: "POST", url: `/api/planner/${itemId}/status`, headers: headers("s-anna"), payload: { status: "needs_confirmation" } });
    expect(toConfirm.statusCode).toBe(200);
    const res = await app.inject({ method: "POST", url: `/api/planner/${itemId}/status`, headers: headers("s-anna"), payload: { status: "closed" } });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { item: Item }).item.status).toBe("closed");
    const log = (await readItem(itemId)).comments;
    expect(log.at(-1)).toMatchObject({ entry: "status", author: "Anna Member", fromStatus: "needs_confirmation", toStatus: "closed" });
    const list = await app.inject({ method: "GET", url: "/api/planner", headers: headers("s-ben") });
    expect(titles(list)).not.toContain("Confirm then close");
  });

  it("lets a person set any of the five statuses, logging each change once", async () => {
    const itemId = await addItem("Override me");
    for (const s of ["in_progress", "needs_confirmation", "shaping", "new"]) {
      const res = await app.inject({ method: "POST", url: `/api/planner/${itemId}/status`, headers: headers("s-ben"), payload: { status: s } });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { item: Item }).item.status).toBe(s);
    }
    // The same status again is answered but logs nothing.
    const same = await app.inject({ method: "POST", url: `/api/planner/${itemId}/status`, headers: headers("s-ben"), payload: { status: "new" } });
    expect(same.statusCode).toBe(200);
    const log = (await readItem(itemId)).comments;
    expect(log.map((c) => c.toStatus)).toEqual(["in_progress", "needs_confirmation", "shaping", "new"]);
    expect(log.every((c) => c.entry === "status" && c.author === "ben")).toBe(true);
  });

  it("refuses an unknown status", async () => {
    const itemId = await addItem("Bad status target");
    const res = await app.inject({ method: "POST", url: `/api/planner/${itemId}/status`, headers: headers("s-anna"), payload: { status: "done" } });
    expect(res.statusCode).toBe(400);
    expect((await readItem(itemId)).item.status).toBe("new");
  });

  it("refuses a viewer's status change", async () => {
    const itemId = await addItem("Viewer status target");
    const res = await app.inject({ method: "POST", url: `/api/planner/${itemId}/status`, headers: headers("s-vic"), payload: { status: "closed" } });
    expect(res.statusCode).toBe(403);
    const read = await readItem(itemId);
    expect(read.item.status).toBe("new");
    expect(read.comments).toEqual([]);
  });
});

describe("deleting an item", () => {
  it("refuses a member's delete and keeps the item", async () => {
    const itemId = await addItem("Member cannot delete");
    const res = await app.inject({ method: "DELETE", url: `/api/planner/${itemId}`, headers: delHeaders("s-anna") });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "only an admin or owner can do this" });
    expect((await readItem(itemId)).item.title).toBe("Member cannot delete");
  });

  it("refuses a viewer's delete", async () => {
    const itemId = await addItem("Viewer cannot delete");
    const res = await app.inject({ method: "DELETE", url: `/api/planner/${itemId}`, headers: delHeaders("s-vic") });
    expect(res.statusCode).toBe(403);
    expect((await readItem(itemId)).item.title).toBe("Viewer cannot delete");
  });

  it("lets an admin delete the item and its comments, leaving a linked conversation in place", async () => {
    const itemId = await addItem("Delete me");
    await app.inject({ method: "POST", url: `/api/planner/${itemId}/comments`, headers: headers("s-anna"), payload: { body: "a note" } });
    const d = deps.dbh.db;
    const conv = (await d.insert(shapeConversations).values({ orgId: id.acme!, userId: uid.anna!, title: "Linked talk", plannerItemId: itemId }).returning())[0]!;
    await d.update(plannerItems).set({ conversationId: conv.id, conversationUserId: uid.anna!, issueUrl: "https://github.com/acme/beacon/issues/7", issueNumber: 7 }).where(eq(plannerItems.id, itemId));

    const res = await app.inject({ method: "DELETE", url: `/api/planner/${itemId}`, headers: delHeaders("s-owner") });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    expect(await d.select().from(plannerItems).where(eq(plannerItems.id, itemId))).toEqual([]);
    expect(await d.select().from(plannerComments).where(eq(plannerComments.itemId, itemId))).toEqual([]);
    const kept = (await d.select().from(shapeConversations).where(eq(shapeConversations.id, conv.id)))[0]!;
    expect(kept.title).toBe("Linked talk");
    expect(kept.plannerItemId).toBeNull();
    const audit = (await d.select().from(auditLog).where(eq(auditLog.action, "planner.delete"))).find((a) => a.target === itemId)!;
    expect(audit).toMatchObject({ orgId: id.acme, actorUserId: uid.owner });
    expect(audit.payload).toMatchObject({ title: "Delete me" });

    const again = await app.inject({ method: "GET", url: `/api/planner/${itemId}`, headers: headers("s-owner") });
    expect(again.statusCode).toBe(404);
  });

  it("lets an admin (not only the owner) delete an item, which then leaves everyone's list (QA)", async () => {
    const itemId = await addItem("Admin deletes me");
    await app.inject({ method: "POST", url: `/api/planner/${itemId}/comments`, headers: headers("s-ben"), payload: { body: "note" } });
    const res = await app.inject({ method: "DELETE", url: `/api/planner/${itemId}`, headers: delHeaders("s-ada") });
    expect(res.statusCode).toBe(200);
    expect(await deps.dbh.db.select().from(plannerComments).where(eq(plannerComments.itemId, itemId))).toEqual([]);
    for (const s of ["s-anna", "s-ben", "s-vic"]) {
      const list = await app.inject({ method: "GET", url: `/api/planner?${ALL}`, headers: headers(s) });
      expect(list.statusCode).toBe(200);
      expect(titles(list)).not.toContain("Admin deletes me");
      const one = await app.inject({ method: "GET", url: `/api/planner/${itemId}`, headers: headers(s) });
      expect(one.statusCode).toBe(404);
    }
  });

  it("answers 404 for another organisation's item", async () => {
    const res = await app.inject({ method: "DELETE", url: `/api/planner/${id["Globex secret"]}`, headers: delHeaders("s-owner") });
    expect(res.statusCode).toBe(404);
  });
});
