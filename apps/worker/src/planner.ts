import { issues, plannerComments, plannerItems, type Db } from "@console/db";
import { and, eq, isNull, lt, ne, or } from "drizzle-orm";
import type { RepoRef } from "./project.js";

/**
 * A planner item follows the issue its conversation opened (openspec
 * 210-compass-planner, design Task 7 and D8): when Compass's own copy of that
 * issue shows it closed, the item moves to Needs confirmation and its log
 * names the issue.
 *
 * Called from `projectIssue`, which every route a close can take reaches (the
 * `issues` and `issue_comment` webhooks and the reconciler). It reads the
 * stored row, after the projection's last-writer-wins guard, so a stale
 * delivery never decides anything. `issue_closed_seen_at` makes it one move
 * per distinct close: a duplicate delivery finds the close already seen, and a
 * close after a reopen carries a later `closed_at` and moves the item again.
 *
 * Closed is a person's decision and is never set or overridden here. The
 * worker acts across organisations by design; the match is on the projected
 * issue's repo, and every log line takes its `org_id` from the item it moved.
 */
export async function followPlannerIssue(db: Db, repo: RepoRef, ghNodeId: string): Promise<number> {
  const row = (
    await db
      .select({ state: issues.state, closedAt: issues.closedAt, number: issues.number })
      .from(issues)
      .where(eq(issues.ghNodeId, ghNodeId))
      .limit(1)
  )[0];
  if (!row || row.state !== "closed" || !row.closedAt) return 0;
  const closedAt = row.closedAt;
  const ref = `${repo.fullName}#${row.number}`;
  return db.transaction(async (tx) => {
    // Read the statuses under the same conditions as the move, so the log
    // line's "from" is the status the item actually left.
    const moved = await tx
      .select({ id: plannerItems.id, orgId: plannerItems.orgId, status: plannerItems.status })
      .from(plannerItems)
      .where(
        and(
          eq(plannerItems.issueRepoId, repo.id),
          eq(plannerItems.issueNumber, row.number),
          ne(plannerItems.status, "closed"),
          or(isNull(plannerItems.issueClosedSeenAt), lt(plannerItems.issueClosedSeenAt, closedAt)),
        ),
      )
      .for("update");
    let count = 0;
    for (const item of moved) {
      const took = await tx
        .update(plannerItems)
        .set({ status: "needs_confirmation", issueClosedSeenAt: closedAt, updatedAt: new Date() })
        .where(
          and(
            eq(plannerItems.id, item.id),
            ne(plannerItems.status, "closed"),
            or(isNull(plannerItems.issueClosedSeenAt), lt(plannerItems.issueClosedSeenAt, closedAt)),
          ),
        )
        .returning({ id: plannerItems.id });
      if (took.length === 0) continue;
      count += 1;
      await tx.insert(plannerComments).values({
        orgId: item.orgId,
        itemId: item.id,
        entry: "status",
        authorKind: "work",
        authorName: ref,
        body: `Issue ${ref} closed`,
        fromStatus: item.status,
        toStatus: "needs_confirmation",
      });
    }
    return count;
  });
}
