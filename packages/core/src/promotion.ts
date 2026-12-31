/**
 * Promotion pull requests: the merges that put epics into production (gate
 * G3). The Release Manager titles one `release(<epics>): …` and lists it on
 * the epic. Usually it goes from the integration branch to the default branch
 * (FACTORY.md §6a). A repo with no integration branch promotes the epic
 * branch itself, or an epic's last task PR, so the branch name alone does not
 * tell a promotion from any other PR there. The orchestrator uses the same rule
 * (its router's `is_promotion`).
 */

const PROMOTION_TITLE = /^release\(([\d,\s#]+)\)\s*:/;

/** The epics a promotion's title names; empty for any other title. */
export function promotedEpics(title: string): number[] {
  const m = PROMOTION_TITLE.exec(title);
  return m ? (m[1]!.match(/\d+/g) ?? []).map(Number) : [];
}

export function isPromotionPull(
  pr: { title: string; headRef: string; baseRef: string },
  repo: { defaultBranch: string; stagingBranch: string | null },
): boolean {
  if (pr.baseRef !== repo.defaultBranch) return false;
  // The integration branch carries everything on it, whatever the title says.
  if (pr.headRef === (repo.stagingBranch ?? "staging")) return true;
  return repo.stagingBranch === null && pr.headRef.startsWith("factory/") && promotedEpics(pr.title).length > 0;
}
