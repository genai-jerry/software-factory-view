import type { GhIssue } from "@console/core";
import { estates, orgs, plannerComments, plannerItems, repos } from "@console/db";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { projectIssue, type RepoRef } from "../src/project.js";
import { testDb } from "./helpers.js";

/**
 * Status follows the linked work, the close half (openspec
 * 210-compass-planner, Task 7). Scenarios: Issue closes, Manual override,
 * Status changes are logged (the automatic move).
 */

type TestDb = Awaited<ReturnType<typeof testDb>>["db"];

function ghIssue(over: Partial<GhIssue> = {}): GhIssue {
  return {
    id: 42,
    node_id: "I_42",
    number: 42,
    title: "Callback reminders",
    state: "open",
    body: null,
    user: { login: "anna" },
    assignees: [],
    labels: [{ name: "factory:intake" }],
    created_at: "2026-11-20T09:00:00Z",
    updated_at: "2026-11-20T09:00:00Z",
    closed_at: null,
    html_url: "https://github.invalid/acme/app/issues/42",
    ...over,
  };
}
const closed = (at: string, over: Partial<GhIssue> = {}) => ghIssue({ state: "closed", closed_at: at, updated_at: at, ...over });

async function seed(db: TestDb, status: "shaping" | "in_progress" | "closed" = "in_progress") {
  const org = (await db.insert(orgs).values({ name: "acme" }).returning())[0]!;
  const estate = (await db.insert(estates).values({ orgId: org.id, name: "acme", installationId: 1 }).returning())[0]!;
  const repo = (await db.insert(repos).values({ orgId: org.id, estateId: estate.id, ghNodeId: "R_1", fullName: "acme/app" }).returning())[0]!;
  const ref: RepoRef = { id: repo.id, orgId: org.id, estateId: estate.id, fullName: "acme/app", defaultBranch: "main", stagingBranch: null };
  const item = (
    await db
      .insert(plannerItems)
      .values({ orgId: org.id, title: "Callback reminders", kind: "idea", status, reportedBy: "Internal", reportedOn: "2026-11-16", issueRepoId: repo.id, issueNumber: 42, issueUrl: "https://github.invalid/acme/app/issues/42" })
      .returning()
  )[0]!;
  // An unlinked item with the same number elsewhere must never move.
  const other = (
    await db.insert(plannerItems).values({ orgId: org.id, title: "Unlinked", kind: "bug", status: "in_progress", reportedBy: "Internal", reportedOn: "2026-11-16" }).returning()
  )[0]!;
  return { ref, item, other, org };
}

async function state(db: TestDb, itemId: string) {
  const item = (await db.select().from(plannerItems).where(eq(plannerItems.id, itemId)))[0]!;
  const log = await db.select().from(plannerComments).where(eq(plannerComments.itemId, itemId)).orderBy(asc(plannerComments.createdAt));
  return { item, log };
}

describe("a linked issue closing moves its planner item", () => {
  it("moves to Needs confirmation once, naming the issue, under duplicate delivery (Issue closes)", async () => {
    const { db } = await testDb();
    const { ref, item, other, org } = await seed(db);
    await projectIssue(db, ref, ghIssue());
    expect((await state(db, item.id)).item.status).toBe("in_progress");

    await projectIssue(db, ref, closed("2026-11-25T10:00:00Z"));
    await projectIssue(db, ref, closed("2026-11-25T10:00:00Z")); // duplicate delivery
    const s = await state(db, item.id);
    expect(s.item.status).toBe("needs_confirmation");
    expect(s.item.issueClosedSeenAt?.toISOString()).toBe("2026-11-25T10:00:00.000Z");
    expect(s.log).toHaveLength(1);
    expect(s.log[0]).toMatchObject({
      orgId: org.id,
      entry: "status",
      authorKind: "work",
      authorUserId: null,
      authorName: "acme/app#42",
      body: "Issue acme/app#42 closed",
      fromStatus: "in_progress",
      toStatus: "needs_confirmation",
    });
    expect((await state(db, other.id)).item.status).toBe("in_progress");
  });

  it("lets the close stand when an older open delivery arrives after it", async () => {
    const { db } = await testDb();
    const { ref, item } = await seed(db);
    await projectIssue(db, ref, closed("2026-11-25T10:00:00Z"));
    await projectIssue(db, ref, ghIssue({ updated_at: "2026-11-24T10:00:00Z" })); // stale: rejected by the projection
    const s = await state(db, item.id);
    expect(s.item.status).toBe("needs_confirmation");
    expect(s.log).toHaveLength(1);
  });

  it("does not move on an open issue, nor on a reopen", async () => {
    const { db } = await testDb();
    const { ref, item } = await seed(db);
    await projectIssue(db, ref, ghIssue({ updated_at: "2026-11-21T10:00:00Z" }));
    expect((await state(db, item.id)).log).toHaveLength(0);
    await projectIssue(db, ref, closed("2026-11-25T10:00:00Z"));
    await projectIssue(db, ref, ghIssue({ updated_at: "2026-11-26T10:00:00Z" })); // reopened
    const s = await state(db, item.id);
    expect(s.item.status).toBe("needs_confirmation");
    expect(s.log).toHaveLength(1);
  });

  it("keeps a status set by hand until the next close, which moves it again (Manual override)", async () => {
    const { db } = await testDb();
    const { ref, item } = await seed(db);
    await projectIssue(db, ref, closed("2026-11-25T10:00:00Z"));
    // A person moves it back to In progress (as the planner API does).
    await db.update(plannerItems).set({ status: "in_progress" }).where(eq(plannerItems.id, item.id));
    // The reconciler sees the same close again: the person's status stays.
    await projectIssue(db, ref, closed("2026-11-25T10:00:00Z"));
    expect((await state(db, item.id)).item.status).toBe("in_progress");
    // Reopened and closed again later: a new close, so it moves again.
    await projectIssue(db, ref, ghIssue({ updated_at: "2026-11-26T10:00:00Z" }));
    await projectIssue(db, ref, closed("2026-11-27T10:00:00Z"));
    const s = await state(db, item.id);
    expect(s.item.status).toBe("needs_confirmation");
    expect(s.log.map((l) => [l.fromStatus, l.toStatus])).toEqual([
      ["in_progress", "needs_confirmation"],
      ["in_progress", "needs_confirmation"],
    ]);
  });

  it("never moves an item a person set to Closed", async () => {
    const { db } = await testDb();
    const { ref, item } = await seed(db, "closed");
    await projectIssue(db, ref, closed("2026-11-25T10:00:00Z"));
    const s = await state(db, item.id);
    expect(s.item.status).toBe("closed");
    expect(s.log).toHaveLength(0);
  });
});
