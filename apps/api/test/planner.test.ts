import { randomBytes } from "node:crypto";
import { CredentialStore, encryptSecret, loadConfig } from "@console/core";
import { auditLog, memberships, orgs, plannerComments, plannerItems, projects, sessions, shapeConversations, users } from "@console/db";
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

type Item = { id: string; title: string; status: string; kind: string; priority: string; area: string; projectId: string | null; projectName: string | null; reportedBy: string; reportedOn: string; orgId: string };
type Group = { projectId: string | null; projectName: string | null; areas: Array<{ area: string; items: Item[] }> };
const titles = (groups: Group[]) => groups.flatMap((g) => g.areas.flatMap((a) => a.items.map((i) => i.title)));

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
      { orgId: acme.id, projectId: beacon.id, area: "Main", title: "Calls marked NotConnected", kind: "bug", priority: "high", status: "in_progress", reportedBy: "Internal", reportedOn: "2026-11-16" },
      { orgId: acme.id, projectId: beacon.id, area: "Main", title: "Urgent dialer fix", kind: "bug", priority: "urgent", status: "new", reportedBy: "Internal", reportedOn: "2026-11-10" },
      { orgId: acme.id, projectId: beacon.id, area: "Main", title: "Not interested prospect called", kind: "bug", priority: "high", status: "closed", reportedBy: "Uability", reportedOn: "2026-11-16" },
      { orgId: acme.id, projectId: beacon.id, area: "Queries", title: "Call back time", kind: "query", priority: "low", status: "new", reportedBy: "Internal", reportedOn: "2026-11-18" },
      { orgId: acme.id, projectId: beacon.id, area: "", title: "No-area idea", kind: "idea", priority: "medium", status: "shaping", reportedBy: "Internal", reportedOn: "2026-11-01" },
      { orgId: acme.id, projectId: atlas.id, area: "Main", title: "Atlas idea", kind: "idea", priority: "medium", status: "new", reportedBy: "Internal", reportedOn: "2026-11-02" },
      { orgId: acme.id, projectId: null, area: "", title: "Loose idea", kind: "idea", priority: "low", status: "needs_confirmation", reportedBy: "Internal", reportedOn: "2026-11-03" },
      { orgId: globex.id, projectId: gproj.id, area: "Main", title: "Globex secret", kind: "bug", priority: "urgent", status: "new", reportedBy: "Gus", reportedOn: "2026-11-20" },
    ])
    .returning({ id: plannerItems.id, title: plannerItems.title });
  for (const s of seeded) id[s.title] = s.id;
}, 60_000);

describe("listing the planner", () => {
  it("groups a member's list by project then area and leaves closed items out by default", async () => {
    const res = await app.inject({ method: "GET", url: "/api/planner", headers: headers("s-anna") });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { orgs: Array<{ id: string; role: string }>; groups: Group[] };
    expect(body.orgs).toEqual([{ id: id.acme, role: "member" }]);
    // Projects by name, "No project" last.
    expect(body.groups.map((g) => g.projectName)).toEqual(["Atlas", "Beacon", null]);
    const beacon = body.groups[1]!;
    // Areas by name, "No area" last.
    expect(beacon.areas.map((a) => a.area)).toEqual(["Main", "Queries", ""]);
    // Priority sort: Urgent before High.
    expect(beacon.areas[0]!.items.map((i) => i.title)).toEqual(["Urgent dialer fix", "Calls marked NotConnected"]);
    const item = beacon.areas[0]!.items[1]!;
    expect(item).toMatchObject({ kind: "bug", priority: "high", status: "in_progress", reportedBy: "Internal", reportedOn: "2026-11-16", projectName: "Beacon" });
    expect(titles(body.groups)).not.toContain("Not interested prospect called");
  });

  it("shows closed items when the Closed filter is asked for", async () => {
    const res = await app.inject({ method: "GET", url: "/api/planner?status=closed", headers: headers("s-anna") });
    expect(res.statusCode).toBe(200);
    expect(titles((res.json() as { groups: Group[] }).groups)).toEqual(["Not interested prospect called"]);
    const all = await app.inject({ method: "GET", url: "/api/planner?status=all", headers: headers("s-anna") });
    expect(titles((all.json() as { groups: Group[] }).groups)).toContain("Not interested prospect called");
  });

  it("sorts by status and by reported date", async () => {
    const byStatus = await app.inject({ method: "GET", url: "/api/planner?sort=status&status=all", headers: headers("s-anna") });
    const main = (byStatus.json() as { groups: Group[] }).groups.find((g) => g.projectName === "Beacon")!.areas[0]!;
    expect(main.items.map((i) => i.status)).toEqual(["new", "in_progress", "closed"]);
    const byDate = await app.inject({ method: "GET", url: "/api/planner?sort=reported&status=all", headers: headers("s-anna") });
    const main2 = (byDate.json() as { groups: Group[] }).groups.find((g) => g.projectName === "Beacon")!.areas[0]!;
    // Newest first; same date breaks on title.
    expect(main2.items.map((i) => i.title)).toEqual(["Calls marked NotConnected", "Not interested prospect called", "Urgent dialer fix"]);
  });

  it("refuses an unknown status or sort", async () => {
    expect((await app.inject({ method: "GET", url: "/api/planner?status=done", headers: headers("s-anna") })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/planner?sort=title", headers: headers("s-anna") })).statusCode).toBe(400);
  });

  it("lets a viewer read the same list", async () => {
    const res = await app.inject({ method: "GET", url: "/api/planner", headers: headers("s-vic") });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { orgs: Array<{ id: string; role: string }>; groups: Group[] };
    expect(body.orgs).toEqual([{ id: id.acme, role: "viewer" }]);
    expect(titles(body.groups)).toContain("Urgent dialer fix");
  });

  it("never returns another organisation's items", async () => {
    const acme = await app.inject({ method: "GET", url: "/api/planner?status=all", headers: headers("s-owner") });
    expect(titles((acme.json() as { groups: Group[] }).groups)).not.toContain("Globex secret");
    const globex = await app.inject({ method: "GET", url: "/api/planner?status=all", headers: headers("s-gus") });
    expect(titles((globex.json() as { groups: Group[] }).groups)).toEqual(["Globex secret"]);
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

  it("requires a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/planner" })).statusCode).toBe(401);
  });
});

describe("reading one item", () => {
  it("returns the item, an empty log and the caller's role", async () => {
    const res = await app.inject({ method: "GET", url: `/api/planner/${id["Atlas idea"]}`, headers: headers("s-vic") });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ item: { title: "Atlas idea", projectName: "Atlas" }, comments: [], role: "viewer" });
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
      payload: { title: "  Callback time not followed  ", kind: "bug", priority: "high", projectId: id.beacon, area: "Main" },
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
      projectId: id.beacon,
      area: "Main",
      orgId: id.acme,
    });
    const list = await app.inject({ method: "GET", url: "/api/planner", headers: headers("s-owner") });
    expect(titles((list.json() as { groups: Group[] }).groups)).toContain("Callback time not followed");
  });

  it("defaults priority to Medium, with no project and no area, and falls back to the login", async () => {
    const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-ben"), payload: { title: "Plain idea", kind: "idea" } });
    expect(res.statusCode).toBe(201);
    expect((res.json() as { item: Item }).item).toMatchObject({ priority: "medium", projectId: null, area: "", reportedBy: "ben", orgId: id.acme });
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
    const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title: "x", kind: "bug", projectId: id.gproj } });
    expect(res.statusCode).toBe(404);
    const asOrg = await app.inject({
      method: "POST",
      url: "/api/planner",
      headers: headers("s-anna"),
      payload: { title: "x", kind: "bug", orgId: id.acme, projectId: id.gproj },
    });
    expect(asOrg.statusCode).toBe(404);
    const otherOrg = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title: "x", kind: "bug", orgId: id.globex } });
    expect(otherOrg.statusCode).toBe(404);
  });

  it("refuses a viewer's add, and adds nothing", async () => {
    const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-vic"), payload: { title: "Viewer idea", kind: "idea" } });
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

describe("editing an item", () => {
  it("lets a member edit an item another member reported", async () => {
    const added = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title: "Anna's idea", kind: "idea", area: "Main" } });
    const itemId = (added.json() as { item: Item }).item.id;
    const res = await app.inject({
      method: "PATCH",
      url: `/api/planner/${itemId}`,
      headers: headers("s-ben"),
      payload: { title: "Ben's better wording", kind: "query", priority: "urgent", projectId: id.atlas, area: "Queries" },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { item: Item }).item).toMatchObject({
      title: "Ben's better wording",
      kind: "query",
      priority: "urgent",
      projectId: id.atlas,
      projectName: "Atlas",
      area: "Queries",
      reportedBy: "Anna Member",
      status: "new",
    });
    // "Shown to everyone": the reporter and a viewer see the edit in their own list.
    for (const sess of ["s-anna", "s-vic"]) {
      const list = await app.inject({ method: "GET", url: "/api/planner", headers: headers(sess) });
      const seen = (list.json() as { groups: Group[] }).groups.flatMap((g) => g.areas.flatMap((a) => a.items)).find((i) => i.id === itemId);
      expect(seen).toMatchObject({ title: "Ben's better wording", priority: "urgent", projectName: "Atlas", area: "Queries", reportedBy: "Anna Member" });
    }
    const cleared =await app.inject({ method: "PATCH", url: `/api/planner/${itemId}`, headers: headers("s-owner"), payload: { projectId: null, area: null } });
    expect((cleared.json() as { item: Item }).item).toMatchObject({ projectId: null, area: "" });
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
    const res = await app.inject({ method: "PATCH", url: `/api/planner/${id["Atlas idea"]}`, headers: headers("s-owner"), payload: { projectId: id.gproj } });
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
        payload: { csv: SHEET, projectId: id.beacon, area: "Main", kind: "bug" },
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
      payload: { csv: "Issue,Reported Date\nA,16-Nov-2026", projectId: id.beacon, area: "Main", kind: "bug" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'the file has no "Reported Issue" column' });
    expect(await acmeRows()).toEqual(before);
  });

  it("refuses a missing area, a bad kind and another organisation's project", async () => {
    const send = (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/api/planner/import", headers: headers("s-owner"), payload: { csv: SHEET, ...payload } });
    expect((await send({ projectId: id.beacon, kind: "bug" })).statusCode).toBe(400);
    expect((await send({ projectId: id.beacon, area: "Main", kind: "task" })).statusCode).toBe(400);
    expect((await send({ projectId: id.gproj, area: "Main", kind: "bug" })).statusCode).toBe(404);
  });

  it("adds the readable rows beside the existing items and reports the rest", async () => {
    const before = await acmeRows();
    const res = await app.inject({
      method: "POST",
      url: "/api/planner/import",
      headers: headers("s-owner"),
      payload: { csv: SHEET, projectId: id.beacon, area: "Main", kind: "bug" },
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
    expect([it0.title, it0.projectId, it0.area, it0.kind, it0.priority, it0.status, it0.reportedBy, it0.reportedOn, it0.reportedByUserId]).toEqual([
      "Imported: calls marked NotConnected",
      id.beacon,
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
    const list = await app.inject({ method: "GET", url: "/api/planner?status=all", headers: headers("s-anna") });
    const all = (list.json() as { groups: Group[] }).groups.flatMap((g) => g.areas.flatMap((a) => a.items));
    expect(all.find((i) => i.title === "Imported: callback time")?.status).toBe("in_progress");
    expect(all.find((i) => i.title === "Imported: calls marked NotConnected")).toMatchObject({ projectName: "Beacon", area: "Main" });

    const audit = await deps.dbh.db.select().from(auditLog).where(and(eq(auditLog.orgId, id.acme!), eq(auditLog.action, "planner.import")));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload).toMatchObject({ added: 3 });
  });

  it("adds the rows again when the same file is imported twice", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/planner/import",
      headers: headers("s-owner"),
      payload: { csv: SHEET, projectId: id.beacon, area: "Main", kind: "bug" },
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
      payload: { csv: today, projectId: id.beacon, area: "Sheet today", kind: "bug" },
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
      payload: { csv: SHEET, projectId: id.beacon, area: "Main", kind: "bug" },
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
  const res = await app.inject({ method: "POST", url: "/api/planner", headers: headers("s-anna"), payload: { title, kind: "idea", projectId: id.beacon, area: "Main" } });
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
    expect(titles((list.json() as { groups: Group[] }).groups)).not.toContain("Close me by hand");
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
    expect(titles((list.json() as { groups: Group[] }).groups)).not.toContain("Confirm then close");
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
      const list = await app.inject({ method: "GET", url: "/api/planner?status=all", headers: headers(s) });
      expect(list.statusCode).toBe(200);
      expect(titles((list.json() as { groups: Group[] }).groups)).not.toContain("Admin deletes me");
      const one = await app.inject({ method: "GET", url: `/api/planner/${itemId}`, headers: headers(s) });
      expect(one.statusCode).toBe(404);
    }
  });

  it("answers 404 for another organisation's item", async () => {
    const res = await app.inject({ method: "DELETE", url: `/api/planner/${id["Globex secret"]}`, headers: delHeaders("s-owner") });
    expect(res.statusCode).toBe(404);
  });
});
