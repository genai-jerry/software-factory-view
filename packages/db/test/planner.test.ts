import { PGlite } from "@electric-sql/pglite";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  movePlannerStatus,
  orgs,
  PLANNER_PRIORITIES,
  PLANNER_STATUSES,
  plannerComments,
  plannerItemProjects,
  plannerItems,
  projects,
  shapeConversations,
  users,
} from "../src/index.js";
import type { Db } from "../src/index.js";

// Planner tables (openspec 210-compass-planner, Task 1): every migration is
// applied to an in-process Postgres exactly as the runtime runner does.
let db: Db;
let orgId: string;
let otherOrgId: string;
let userId: string;

beforeAll(async () => {
  const pg = new PGlite();
  const dir = join(dirname(fileURLToPath(import.meta.url)), "../migrations");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const text = await readFile(join(dir, file), "utf8");
    for (const stmt of text.split("--> statement-breakpoint")) {
      const s = stmt.trim();
      if (s) await pg.exec(s);
    }
  }
  db = drizzle(pg) as unknown as Db;
  const [o1] = await db.insert(orgs).values({ name: "Acme" }).returning();
  const [o2] = await db.insert(orgs).values({ name: "Other" }).returning();
  const [u] = await db.insert(users).values({ ghUserId: 1, login: "ana", name: "Ana" }).returning();
  orgId = o1!.id;
  otherOrgId = o2!.id;
  userId = u!.id;
}, 60_000);

async function newItem(over: Partial<typeof plannerItems.$inferInsert> = {}) {
  const [row] = await db
    .insert(plannerItems)
    .values({ orgId, title: "Calls marked NotConnected", kind: "bug", reportedBy: "Internal", reportedOn: "2026-11-16", ...over })
    .returning();
  return row!;
}

describe("planner tables", () => {
  it("stores an item with its defaults and its organisation", async () => {
    const item = await newItem();
    expect(item.orgId).toBe(orgId);
    expect(item.status).toBe("new");
    expect(item.priority).toBe("medium");
    expect(item.area).toBe("");
    expect(item.reportedOn).toBe("2026-11-16");
    expect(item.conversationId).toBeNull();

    // Every row carries its organisation, so a scoped read never sees another's.
    await newItem({ orgId: otherOrgId, title: "Elsewhere" });
    const mine = await db.select().from(plannerItems).where(eq(plannerItems.orgId, orgId));
    expect(mine.every((r) => r.orgId === orgId)).toBe(true);
    expect(mine.some((r) => r.title === "Elsewhere")).toBe(false);
  });

  it("deleting an item deletes its comments and clears the conversation's link", async () => {
    const item = await newItem();
    await db.insert(plannerComments).values([
      { orgId, itemId: item.id, entry: "comment", authorKind: "import", authorName: "Sheet import", body: "16-Nov: first", ordinal: 0 },
      { orgId, itemId: item.id, entry: "comment", authorKind: "import", authorName: "Sheet import", body: "17-Nov: second", ordinal: 1 },
    ]);
    const [conv] = await db
      .insert(shapeConversations)
      .values({ orgId, userId, title: "Shape it", scope: "new", plannerItemId: item.id })
      .returning();
    await db.update(plannerItems).set({ conversationId: conv!.id, conversationUserId: userId }).where(eq(plannerItems.id, item.id));

    await db.delete(plannerItems).where(eq(plannerItems.id, item.id));

    expect(await db.select().from(plannerComments).where(eq(plannerComments.itemId, item.id))).toHaveLength(0);
    const [left] = await db.select().from(shapeConversations).where(eq(shapeConversations.id, conv!.id));
    expect(left).toBeDefined();
    expect(left!.plannerItemId).toBeNull();
  });

  it("deleting the project or the conversation keeps the item", async () => {
    const [proj] = await db.insert(projects).values({ orgId, name: "Beacon" }).returning();
    const [conv] = await db.insert(shapeConversations).values({ orgId, userId, title: "c", scope: "new" }).returning();
    const item = await newItem({ conversationId: conv!.id });
    await db.insert(plannerItemProjects).values({ itemId: item.id, projectId: proj!.id });
    await db.delete(projects).where(eq(projects.id, proj!.id));
    await db.delete(shapeConversations).where(eq(shapeConversations.id, conv!.id));
    const [kept] = await db.select().from(plannerItems).where(eq(plannerItems.id, item.id));
    expect(await db.select().from(plannerItemProjects)).toEqual([]);
    expect(kept!.conversationId).toBeNull();
  });
});

describe("movePlannerStatus", () => {
  it("moves the status and writes one status entry", async () => {
    const item = await newItem();
    await movePlannerStatus(db, item, "shaping", { kind: "person", userId, name: "Ana" });

    const [after] = await db.select().from(plannerItems).where(eq(plannerItems.id, item.id));
    expect(after!.status).toBe("shaping");
    const log = await db.select().from(plannerComments).where(eq(plannerComments.itemId, item.id));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      entry: "status",
      authorKind: "person",
      authorUserId: userId,
      authorName: "Ana",
      body: "Status: New → Shaping",
      fromStatus: "new",
      toStatus: "shaping",
      orgId,
    });
  });

  it("logs the linked work as the author", async () => {
    const item = await newItem({ status: "in_progress" });
    await movePlannerStatus(db, item, "needs_confirmation", { kind: "work", name: "acme/app#7" }, { issueClosedSeenAt: new Date() });
    const [after] = await db.select().from(plannerItems).where(eq(plannerItems.id, item.id));
    expect(after!.status).toBe("needs_confirmation");
    expect(after!.issueClosedSeenAt).not.toBeNull();
    const log = await db.select().from(plannerComments).where(eq(plannerComments.itemId, item.id));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ authorKind: "work", authorUserId: null, authorName: "acme/app#7", body: "Status: In progress → Needs confirmation" });
  });

  it("writes no entry when the status is unchanged", async () => {
    const item = await newItem({ status: "shaping" });
    await movePlannerStatus(db, item, "shaping", { kind: "person", userId, name: "Ana" });
    expect(await db.select().from(plannerComments).where(eq(plannerComments.itemId, item.id))).toHaveLength(0);

    // Extra columns still apply, still without a log entry.
    await movePlannerStatus(db, item, "shaping", { kind: "person", userId, name: "Ana" }, { conversationUserId: userId });
    const [after] = await db.select().from(plannerItems).where(eq(plannerItems.id, item.id));
    expect(after!.conversationUserId).toBe(userId);
    expect(await db.select().from(plannerComments).where(eq(plannerComments.itemId, item.id))).toHaveLength(0);
  });

  it("keeps the log in date order", async () => {
    const item = await newItem();
    await movePlannerStatus(db, item, "shaping", { kind: "person", userId, name: "Ana" });
    await movePlannerStatus(db, { ...item, status: "shaping" }, "in_progress", { kind: "work", name: "acme/app#8" });
    const log = await db
      .select()
      .from(plannerComments)
      .where(eq(plannerComments.itemId, item.id))
      .orderBy(asc(plannerComments.createdAt), asc(plannerComments.ordinal));
    expect(log.map((e) => e.toStatus)).toEqual(["shaping", "in_progress"]);
  });
});

describe("planner code lists", () => {
  it("ranks Urgent first and statuses in lifecycle order", () => {
    expect([...PLANNER_PRIORITIES].sort((a, b) => a.rank - b.rank).map((p) => p.label)).toEqual(["Urgent", "High", "Medium", "Low"]);
    expect(PLANNER_STATUSES.map((s) => s.label)).toEqual(["New", "Shaping", "In progress", "Needs confirmation", "Closed"]);
  });

  it("keeps each item's project when the planner moves to one or more projects (0039)", async () => {
    const [proj] = await db.insert(projects).values({ orgId, name: "Kept" }).returning();
    const placed = await newItem({ title: "had a project" });
    const loose = await newItem({ title: "had none" });
    await db.execute(sql`UPDATE planner_items SET project_id = ${proj!.id} WHERE id = ${placed.id}`);
    const file = await readFile(join(dirname(fileURLToPath(import.meta.url)), "../migrations/0039_planner_projects.sql"), "utf8");
    // Twice: a re-run adds nothing.
    for (let n = 0; n < 2; n++) for (const stmt of file.split("--> statement-breakpoint")) await db.execute(sql.raw(stmt));
    expect(await db.select().from(plannerItemProjects).where(eq(plannerItemProjects.itemId, placed.id))).toEqual([{ itemId: placed.id, projectId: proj!.id }]);
    expect(await db.select().from(plannerItemProjects).where(eq(plannerItemProjects.itemId, loose.id))).toEqual([]);
  });
});
