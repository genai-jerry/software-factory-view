import { isPromotionPull, promotedEpics } from "@console/core";
import { issues, pullRequests, repos } from "@console/db";
import { and, eq, inArray } from "drizzle-orm";
import type { AppDeps } from "./context.js";

type Pull = typeof pullRequests.$inferSelect;

/**
 * The open pull requests that ship this epic, and no other's. "Ship to
 * production" merges every promotion in this list, so a PR belongs here only
 * when it carries this epic:
 *
 * - in the epic's own repo, a promotion whose title names it;
 * - in another repo that holds some of its tasks, a promotion whose title
 *   names its number, unless that repo has an epic of its own with the number;
 * - in either, the integration branch promoted under a title that names no
 *   epic at all: it carries whatever is on that branch.
 *
 * The epic's own task PRs that are still open are listed too, for reading.
 */
export async function loadReleaseTrain(
  deps: AppDeps,
  epic: { id: string; orgId: string; number: number },
  home: { id: string },
): Promise<Pull[]> {
  const { db } = deps.dbh;
  const tasks = await db.select({ repoId: issues.repoId, number: issues.number }).from(issues).where(eq(issues.parentIssueId, epic.id));
  const repoIds = [...new Set([home.id, ...tasks.map((t) => t.repoId)])];
  const taskKeys = new Set(tasks.map((t) => `${t.repoId}#${t.number}`));
  const namesakes = new Set(
    (
      await db
        .select({ repoId: issues.repoId })
        .from(issues)
        .where(and(inArray(issues.repoId, repoIds), eq(issues.number, epic.number), eq(issues.kind, "epic")))
    )
      .map((r) => r.repoId)
      .filter((id) => id !== home.id),
  );
  const open = await db
    .select({ pr: pullRequests, defaultBranch: repos.defaultBranch, stagingBranch: repos.stagingBranch })
    .from(pullRequests)
    .innerJoin(repos, eq(repos.id, pullRequests.repoId))
    .where(and(eq(pullRequests.orgId, epic.orgId), eq(pullRequests.state, "open"), inArray(pullRequests.repoId, repoIds)))
    .orderBy(pullRequests.number);
  const train: Pull[] = [];
  for (const { pr, ...repo } of open) {
    if (isPromotionPull(pr, repo)) {
      const named = promotedEpics(pr.title);
      if (named.length === 0 || (named.includes(epic.number) && !namesakes.has(pr.repoId))) train.push({ ...pr, kind: "promotion" });
    } else if (pr.kind === "task" && taskKeys.has(`${pr.repoId}#${pr.issueNumber}`)) {
      train.push(pr);
    }
  }
  return train;
}
