import { CredentialStore, encryptSecret, loadConfig } from "@console/core";
import { auditLog, estates, memberships, orgs, plannerItemProjects, plannerItems, projects, repos, sessions, shapeConversations, users } from "@console/db";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppDeps } from "../src/context.js";

/**
 * Who sees what in the planner. Mia is added to Beacon only, Zed to no
 * project, Vic is a viewer in Beacon, and Ada is an admin on no list. One item
 * is in Atlas only, one in both, one in Beacon only and one in no project.
 */
const MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
let app: Awaited<ReturnType<typeof buildApp>>;
let deps: AppDeps;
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
  const org = (await d.insert(orgs).values({ name: "acme" }).returning())[0]!;
  const people = [["ada", "admin"], ["mia", "member"], ["zed", "member"], ["vic", "viewer"], ["gus", null]] as const;
  for (const [i, [login, role]] of people.entries()) {
    const u = (await d.insert(users).values({ ghUserId: i + 1, login, encryptedOauthToken: encryptSecret("t", MASTER_KEY) }).returning())[0]!;
    id[login] = u.id;
    if (!role) continue; // Gus is in no organisation.
    await d.insert(memberships).values({ orgId: org.id, userId: u.id, role });
    await d.insert(sessions).values({ id: `s-${login}`, userId: u.id, expiresAt: new Date(Date.now() + 3600_000) });
  }
  for (const name of ["Atlas", "Beacon"]) id[name] = (await d.insert(projects).values({ orgId: org.id, name }).returning())[0]!.id;
  const estate = (await d.insert(estates).values({ orgId: org.id, name: "acme", installationId: 1 }).returning())[0]!;
  id.repo = (await d.insert(repos).values({ orgId: org.id, estateId: estate.id, ghNodeId: "R1", fullName: "acme/api", projectId: id.Beacon, factoryEnabled: true }).returning())[0]!.id;
  const item = async (title: string, area: string, inside: string[], reportedBy: string) => {
    const row = (await d.insert(plannerItems).values({ orgId: org.id, area, title, kind: "idea", reportedBy, reportedOn: "2026-12-01" }).returning())[0]!;
    if (inside.length > 0) await d.insert(plannerItemProjects).values(inside.map((p) => ({ itemId: row.id, projectId: id[p]! })));
    id[title] = row.id;
  };
  await item("Atlas plan", "Atlas area", ["Atlas"], "Atlas person");
  await item("Shared plan", "Main", ["Atlas", "Beacon"], "Internal");
  await item("Beacon plan", "Main", ["Beacon"], "Internal");
  await item("Loose plan", "Loose area", [], "Loose person");
}, 60_000);

type Named = Array<{ name: string }>;
type Listed = { rows: Array<{ title: string; projects: Named }>; projects: Named; noProject: number | null; areas: Array<{ area: string }>; reporters: string[]; total: number };
const call = (who: string, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie: `console_session=s-${who}`, "x-console-csrf": "1", ...(payload ? { "content-type": "application/json" } : {}) }, ...(payload ? { payload } : {}) });
const list = async (who: string, query = "") => (await call(who, "GET", `/api/planner${query}`)).json() as Listed;
const titles = (l: Listed) => l.rows.map((r) => r.title).sort();
const projectsOf = (res: { json: () => unknown }) => (res.json() as { item: { projects: Named } }).item.projects.map((p) => p.name);
const setPeople = (who: string, logins: string[]) => call(who, "POST", `/api/projects/${id.Beacon}/members`, { userIds: logins.map((p) => id[p]) });

describe("the planner by project", () => {
  it("shows a member nothing until an admin adds them, then only their project", async () => {
    expect(await list("mia")).toMatchObject({ rows: [], total: 0, projects: [], noProject: null, areas: [], reporters: [] });
    expect((await setPeople("mia", ["mia"])).statusCode).toBe(403);
    expect((await setPeople("ada", ["mia", "gus"])).statusCode).toBe(400);
    expect((await setPeople("ada", ["mia", "vic"])).statusCode).toBe(200);

    const seen = await list("mia");
    expect(titles(seen)).toEqual(["Beacon plan", "Shared plan"]);
    // Nothing of another project leaks: not its name, its areas or its people.
    expect(JSON.stringify(seen)).not.toMatch(/Atlas|Loose/);
    expect(seen.noProject).toBeNull();
    expect(titles(await list("zed"))).toEqual([]);
    const audit = await deps.dbh.db.select().from(auditLog).where(eq(auditLog.action, "project.members"));
    expect(audit[0]).toMatchObject({ target: "Beacon", payload: { people: ["mia", "vic"] } });
  });

  it("lists the people, with owners and admins always in", async () => {
    const res = await call("mia", "GET", `/api/projects/${id.Beacon}/members`);
    const people = (res.json() as { people: Array<{ login: string; added: boolean; always: boolean }> }).people;
    expect(people.map((p) => [p.login, p.added, p.always])).toEqual([["ada", false, true], ["mia", true, false], ["vic", true, false], ["zed", false, false]]);
  });

  it("shows an admin everything, and filters by project or none", async () => {
    const all = await list("ada");
    expect(all).toMatchObject({ total: 4, noProject: 1 });
    expect(all.projects.map((p) => p.name)).toEqual(["Atlas", "Beacon"]);
    expect(titles(await list("ada", `?project=${id.Atlas}`))).toEqual(["Atlas plan", "Shared plan"]);
    expect(titles(await list("ada", "?project=none"))).toEqual(["Loose plan"]);
    expect((await call("ada", "GET", "/api/planner?project=x")).statusCode).toBe(400);
    // A member asking for a project they are not in learns nothing, and "none" is empty for them.
    expect((await call("mia", "GET", `/api/planner?project=${id.Atlas}`)).statusCode).toBe(404);
    expect(titles(await list("mia", "?project=none"))).toEqual([]);
    expect(titles(await list("mia", "?q=plan"))).toEqual(["Beacon plan", "Shared plan"]);
  });

  it("answers 404 on every route for an item outside the person's projects", async () => {
    for (const title of ["Atlas plan", "Loose plan"]) {
      const at = `/api/planner/${id[title]}`;
      const tries = await Promise.all([
        call("mia", "GET", at),
        call("mia", "PATCH", at, { title: "taken" }),
        call("mia", "POST", `${at}/comments`, { body: "hello" }),
        call("mia", "POST", `${at}/status`, { status: "closed" }),
        call("mia", "DELETE", at),
        call("mia", "POST", "/api/shape", { plannerItemId: id[title], repoId: id.repo }),
      ]);
      expect(tries.map((r) => r.statusCode)).toEqual([404, 404, 404, 404, 404, 404]);
      const row = (await deps.dbh.db.select().from(plannerItems).where(eq(plannerItems.id, id[title]!)))[0]!;
      expect(row).toMatchObject({ title, status: "new", conversationId: null });
    }
    expect(await deps.dbh.db.select().from(shapeConversations)).toEqual([]);
  });

  it("lets a viewer in a project read it and not write", async () => {
    expect(titles(await list("vic"))).toEqual(["Beacon plan", "Shared plan"]);
    expect((await call("vic", "PATCH", `/api/planner/${id["Beacon plan"]}`, { title: "x" })).statusCode).toBe(403);
    expect((await call("vic", "POST", "/api/planner", { title: "x", kind: "idea", projectIds: [id.Beacon] })).statusCode).toBe(403);
  });

  it("needs at least one project on an add, and only one's own", async () => {
    expect((await call("mia", "POST", "/api/planner", { title: "x", kind: "idea" })).json()).toEqual({ error: "pick at least one project" });
    expect((await call("mia", "POST", "/api/planner", { title: "x", kind: "idea", projectIds: [id.Atlas] })).statusCode).toBe(404);
    const both = await call("ada", "POST", "/api/planner", { title: "Two homes", kind: "idea", projectIds: [id.Beacon, id.Atlas] });
    expect(both.statusCode).toBe(201);
    expect(projectsOf(both)).toEqual(["Atlas", "Beacon"]);
    await deps.dbh.db.delete(plannerItems).where(eq(plannerItems.title, "Two homes"));
  });

  it("keeps a project the editor cannot see", async () => {
    const res = await call("mia", "PATCH", `/api/planner/${id["Shared plan"]}`, { projectIds: [id.Beacon] });
    expect(projectsOf(res)).toEqual(["Beacon"]);
    expect(titles(await list("ada", `?project=${id.Atlas}`))).toContain("Shared plan");
  });

  it("lets only an admin place the loose items, all at once", async () => {
    const assign = (who: string, query: string) => call(who, "POST", `/api/planner/assign?project=none${query}`, { projectIds: [id.Beacon] });
    expect((await assign("mia", "")).statusCode).toBe(403);
    // The list's filters decide which: nothing matches this term.
    expect((await assign("ada", "&q=nothing")).json()).toEqual({ assigned: 0 });
    expect((await assign("ada", "")).json()).toEqual({ assigned: 1 });
    expect(titles(await list("mia"))).toEqual(["Beacon plan", "Loose plan", "Shared plan"]);
    // Items already in a project were not touched.
    expect(titles(await list("ada", `?project=${id.Atlas}`))).toEqual(["Atlas plan", "Shared plan"]);
  });

  it("takes access away at once when someone is removed", async () => {
    expect((await setPeople("ada", [])).statusCode).toBe(200);
    expect(titles(await list("mia"))).toEqual([]);
    expect((await call("mia", "GET", `/api/planner/${id["Beacon plan"]}`)).statusCode).toBe(404);
  });
});
