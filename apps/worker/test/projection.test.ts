import { loadConfig, AppAuth } from "@console/core";
import { comments, issues, issueStateHistory, plannerComments, plannerItems, pullRequests, repos, runs, threadEntries, threads, webhookDeliveries } from "@console/db";
import { describe, expect, it } from "vitest";
import { processWebhook, type WebhookJob } from "../src/ingest.js";
import { fixtureDeliveries } from "./fixtures.js";
import { testDb } from "./helpers.js";

const cfg = loadConfig({ CONSOLE_MASTER_KEY: "" } as never); // empty key: artifact prefetch (network) disabled
const auth = new AppAuth({ apiUrl: "https://api.invalid", appId: "", privateKeyPem: "", oauthClientId: "", oauthClientSecret: "" });

async function ledgerInsert(db: Awaited<ReturnType<typeof testDb>>["db"], job: WebhookJob): Promise<void> {
  await db.insert(webhookDeliveries).values({ deliveryGuid: job.deliveryGuid, event: job.event }).onConflictDoNothing();
}

/** The fixtures' task #21, closed on GitHub: the close a linked planner item follows. */
function closeTask21(): WebhookJob {
  const at = "2026-08-03T09:00:00Z";
  return {
    deliveryGuid: "guid-close-21",
    event: "issues",
    payload: {
      action: "closed",
      issue: {
        id: 21, node_id: "I_task21", number: 21, title: "task(backend): reminder scheduler", state: "closed",
        body: "Parent: #16\n\nImplement the scheduler.", user: { login: "factory-bot" }, labels: [{ name: "factory:ready" }],
        created_at: "2026-08-01T12:00:00Z", updated_at: at, closed_at: at,
        html_url: "https://github.com/acme/insurance-app-base/issues/21",
      },
      repository: { node_id: "R_repo1", full_name: "acme/insurance-app-base", default_branch: "main", private: true },
      installation: { id: 777 },
      sender: { login: "alice" },
    },
  };
}

/** Once the installation has made the repo row, link a planner item to task #21. */
async function linkPlannerItem(db: Awaited<ReturnType<typeof testDb>>["db"]): Promise<void> {
  const repo = (await db.select().from(repos).limit(1))[0]!;
  await db.insert(plannerItems).values({
    orgId: repo.orgId, title: "Reminder scheduler", kind: "idea", status: "in_progress", reportedBy: "Internal",
    reportedOn: "2026-07-30", issueRepoId: repo.id, issueNumber: 21,
  });
}

async function snapshot(db: Awaited<ReturnType<typeof testDb>>["db"]) {
  const issueRows = (await db.select().from(issues)).map((i) => ({
    number: i.number,
    title: i.title,
    kind: i.kind,
    state: i.factoryState,
    hasParent: i.parentIssueId !== null,
  }));
  const commentRows = (await db.select().from(comments)).map((c) => ({
    node: c.ghNodeId,
    isAgent: c.isAgent,
    isApproval: c.isApproval,
    thread: c.consoleMarkers.thread ?? null,
  }));
  const prRows = (await db.select().from(pullRequests)).map((p) => ({ number: p.number, kind: p.kind, issue: p.issueNumber }));
  const historyCount = (await db.select().from(issueStateHistory)).length;
  const threadRows = (await db.select().from(threads)).map((t) => t.topicRef).sort();
  const entryRows = (await db.select().from(threadEntries)).length;
  const runRows = (await db.select().from(runs)).map((r) => ({ id: r.ghRunId, role: r.role, conclusion: r.conclusion }));
  // A planner item linked to task #21 follows its close (epic 210, Task 7).
  const plannerRows = (await db.select().from(plannerItems)).map((p) => ({ title: p.title, status: p.status, seen: p.issueClosedSeenAt?.toISOString() ?? null }));
  const plannerLog = (await db.select().from(plannerComments)).map((c) => ({ body: c.body, from: c.fromStatus, to: c.toStatus }));
  return {
    planner: plannerRows,
    plannerLog,
    issues: issueRows.sort((a, b) => a.number - b.number),
    comments: commentRows.sort((a, b) => a.node.localeCompare(b.node)),
    prs: prRows,
    historyCount,
    threads: threadRows,
    entryCount: entryRows,
    runs: runRows,
  };
}

describe("projection pipeline", () => {
  it("projects a full epic flow: kinds, states, threads, classification", async () => {
    const { db } = await testDb();
    for (const job of fixtureDeliveries()) {
      await ledgerInsert(db, job);
      await processWebhook(db, cfg, auth, job);
    }
    const s = await snapshot(db);

    expect(s.issues).toEqual([
      { number: 16, title: "Payment reminders", kind: "epic", state: "factory:spec-approved", hasParent: false },
      { number: 21, title: "task(backend): reminder scheduler", kind: "task", state: "factory:ready", hasParent: true },
    ]);
    // Classification: agent comment, exact Approved, console-threaded reply.
    expect(s.comments).toEqual([
      { node: "IC_c1", isAgent: true, isApproval: false, thread: null },
      { node: "IC_c2", isAgent: false, isApproval: true, thread: null },
      { node: "IC_c3", isAgent: false, isApproval: false, thread: "artifact/proposal" },
    ]);
    expect(s.prs).toEqual([{ number: 17, kind: "spec", issue: 16 }]);
    // Epic default threads + task thread exist; three comments filed into threads.
    expect(s.threads).toContain("gate/spec");
    expect(s.threads).toContain("artifact/proposal");
    expect(s.threads).toContain("inbox");
    expect(s.entryCount).toBe(3);
    expect(s.runs).toEqual([{ id: 42001, role: null, conclusion: "success" }]);
    // Label events recorded: intake +, intake -, spec-ready +, spec-approved +, task ready + = 5
    expect(s.historyCount).toBe(5);
  });

  it("is idempotent and order-tolerant: shuffled + duplicated replay converges to the same state", async () => {
    const forward = await testDb();
    const [first, ...others] = [...fixtureDeliveries(), closeTask21()];
    for (const job of [first!, ...others]) {
      await ledgerInsert(forward.db, job);
      await processWebhook(forward.db, cfg, auth, job);
      if (job === first) await linkPlannerItem(forward.db);
    }
    const expected = await snapshot(forward.db);
    expect(expected.planner).toEqual([{ title: "Reminder scheduler", status: "needs_confirmation", seen: "2026-08-03T09:00:00.000Z" }]);
    expect(expected.plannerLog).toEqual([{ body: "Issue acme/insurance-app-base#21 closed", from: "in_progress", to: "needs_confirmation" }]);

    // Reversed within constraints (installation first so repo rows exist — in
    // production ensureRepo creates them on demand from any event), plus every
    // delivery processed twice.
    const jobs = [...fixtureDeliveries(), closeTask21()];
    const [install, ...rest] = jobs;
    const shuffled = [install!, ...rest.reverse(), ...jobs];
    const replay = await testDb();
    for (const [i, job] of shuffled.entries()) {
      await ledgerInsert(replay.db, job);
      await processWebhook(replay.db, cfg, auth, job);
      if (i === 0) await linkPlannerItem(replay.db);
    }
    const got = await snapshot(replay.db);

    // The linked item moved once, whatever the order and however often the close arrived.
    expect(got.planner).toEqual(expected.planner);
    expect(got.plannerLog).toEqual(expected.plannerLog);

    expect(got.issues).toEqual(expected.issues);
    expect(got.comments).toEqual(expected.comments);
    expect(got.prs).toEqual(expected.prs);
    expect(got.threads).toEqual(expected.threads);
    expect(got.entryCount).toEqual(expected.entryCount);
    expect(got.runs).toEqual(expected.runs);
    // History dedupes on (issue, sourceEventId): duplicates add nothing.
    expect(got.historyCount).toBe(expected.historyCount);
  });
});
