import { mintForOrchestrator } from "@console/core";
import { estates } from "@console/db";
import { eq } from "drizzle-orm";
import type { AppDeps } from "./context.js";
import { dispatchFactoryRole, type OrchestratorDispatch } from "./orchestrator-dispatch.js";

/**
 * The role the factory runs on its own at each epic state that waits on the
 * factory rather than on a person. An epic sitting at one of these with no
 * run live is a hand-off that was missed (an event lost, an engine down, a
 * router that skipped it), and the fix is to start that role by hand.
 */
export const ROLE_FOR_STATE: Record<string, string> = {
  "factory:intake": "intake",
  "factory:spec-approved": "planner",
  "factory:planned": "architect",
  "factory:design-approved": "dispatch",
};

/**
 * The fast lane keeps one label from start to finish, so its state never says
 * a run is missing. It may be started by hand only after its last run failed.
 */
export const FAST_TRACK_STATE = "factory:fast-track";

/** How often the orchestrator restarts a failed role by itself (its reconcile.MAX_RETRIES). */
const FACTORY_RETRIES = 2;
/** Endings that are not the role's fault: the orchestrator restarts these without counting them. */
const NOT_COUNTED = /^(Interrupted:|Claude usage limit reached|Could not get a Claude credential)/;

export interface FailedRun {
  runId: string | null;
  outOfTime: boolean;
  finishedAt: string;
  /** The factory starts it again by itself. */
  retrying: boolean;
}

/** The newest run, when it ended without doing its job: it failed or ran out of time. */
export function lastFailedRun(runs: unknown[]): FailedRun | null {
  const list = runs
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === "object")
    .sort((a, b) => String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")));
  const failed = (r: Record<string, unknown>) => r.outcome === "error" || r.outcome === "timeout";
  const newest = list[0];
  if (!newest || typeof newest.finished_at !== "string" || !failed(newest)) return null;
  let count = 0;
  for (const r of list) {
    if (r.role !== newest.role || r.outcome === "success") break;
    if (failed(r) && !NOT_COUNTED.test(String(r.error ?? ""))) count++;
  }
  return {
    runId: typeof newest.id === "string" ? newest.id : null,
    outOfTime: newest.outcome === "timeout",
    finishedAt: newest.finished_at,
    retrying: count <= FACTORY_RETRIES,
  };
}

/**
 * Start one factory role on an issue through the orchestrator, the way the
 * profiler is started from onboarding: a fresh installation token so the role
 * can write as the App. No Claude credential rides along: the orchestrator
 * fetches the work owner's personal token from Compass before the run.
 */
export async function startFactoryRole(
  deps: AppDeps,
  args: { orgId: string; estateId: string; owner: string; repo: string; issue: number; role: string },
): Promise<OrchestratorDispatch> {
  const estate = (await deps.dbh.db.select().from(estates).where(eq(estates.id, args.estateId)).limit(1))[0];
  let githubToken: string | undefined;
  let githubTokenExpiresAt: string | undefined;
  try {
    const auth = await deps.credentials.auth();
    if (auth && estate) {
      const minted = await mintForOrchestrator(auth, estate.installationId);
      githubToken = minted.token;
      githubTokenExpiresAt = new Date(minted.expiresAt).toISOString();
    }
  } catch {
    /* the orchestrator can still mint its own token from a real App key */
  }
  return dispatchFactoryRole(deps.cfg, {
    owner: args.owner,
    repo: args.repo,
    role: args.role,
    issue: args.issue,
    githubToken,
    githubTokenExpiresAt,
    installationId: estate?.installationId,
  });
}
