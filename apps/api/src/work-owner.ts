import { InstallationClient, filedFromRefFromBody, githubActionsEnabled, parentRefFromBody, plainTitle } from "@console/core";
import { WORK_DISOWN, WORK_OWN, auditLog, estates, issues, memberships, orgs, repos, telegramLinks, tokenWaits, users } from "@console/db";
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { AppDeps } from "./context.js";
import { fetchOrchestratorRuns } from "./orchestrator-dispatch.js";
import { displayName, personalTokenMeta } from "./personal-token.js";
import { startFactoryRole } from "./start-role.js";
import { esc } from "./telegram/client.js";
import { telegramApi, telegramEnabled } from "./telegram/index.js";

/**
 * Whose token a factory run on an issue uses: the owner of the work, who is
 * the person who opened its root item (the epic, or a standalone issue).
 * Tasks, test cases, bugs and fix tasks inherit their epic's owner: the walk
 * follows the projected parent link, else the body's `Part of owner/repo#n`,
 * else the `(<n>)` in a `task(<n>)`-style title, else the body's
 * `Filed from owner/repo#n` (an issue a factory role filed while running on
 * another one), across repositories.
 *
 * The owner of a root item is the Compass user who opened it through Compass
 * (the `work.add` audit row openWorkIssue writes), else its GitHub author
 * mapped to a Compass member of the repo's org by GitHub id or login.
 *
 * Work with neither (an App or bot author, or one who is not in Compass) is
 * owned by whoever took it on: "Make it mine" on its page, or assigning it to
 * themselves on GitHub (`WORK_OWN`). Only a person's own act counts, because
 * the owner's subscription pays for the runs: being assigned by someone else
 * changes nothing, and neither does taking on work that has an owner.
 */

export interface WorkOwner {
  id: string;
  login: string;
  name: string | null;
}

export interface WorkRef {
  orgId: string;
  estateId: string;
  repo: string;
  number: number;
  issueId: string | null;
  title: string;
}

export type OwnerResolution =
  | { kind: "unknown-repo" }
  | { kind: "owner"; owner: WorkOwner; issue: WorkRef; root: WorkRef }
  | { kind: "none"; issue: WorkRef; root: WorkRef };

type RepoRow = { id: string; orgId: string; estateId: string; fullName: string };

/** What the walk needs of an issue, from the projection or, failing that, GitHub. */
interface IssueFacts {
  issueId: string | null;
  title: string;
  body: string | null;
  author: string | null;
  authorId: number | null;
  authorIsBot: boolean;
  parentIssueId: string | null;
}

/** Reads one issue from GitHub when the projection does not have it yet. Injected in tests. */
export type LiveIssueReader = (repo: RepoRow, number: number) => Promise<IssueFacts | null>;

const MAX_HOPS = 6;
/** `task(12): …`, `test(12): …`, `bug(12) …`: the number of the epic it belongs to. */
const TITLE_PARENT = /^\s*[a-z][\w-]*\((\d+)\)/i;

async function repoByName(deps: AppDeps, fullName: string): Promise<RepoRow | null> {
  const row = (
    await deps.dbh.db
      .select({ id: repos.id, orgId: repos.orgId, estateId: repos.estateId, fullName: repos.fullName })
      .from(repos)
      .where(sql`lower(${repos.fullName}) = lower(${fullName})`)
      .limit(1)
  )[0];
  return row ?? null;
}

async function repoById(deps: AppDeps, id: string): Promise<RepoRow | null> {
  const row = (
    await deps.dbh.db
      .select({ id: repos.id, orgId: repos.orgId, estateId: repos.estateId, fullName: repos.fullName })
      .from(repos)
      .where(eq(repos.id, id))
      .limit(1)
  )[0];
  return row ?? null;
}

function isBotLogin(login: string | null): boolean {
  return Boolean(login && /\[bot\]$/i.test(login));
}

/** The default live reader: the issue through the App installation, best-effort. */
export function githubIssueReader(deps: AppDeps): LiveIssueReader {
  return async (repo, number) => {
    try {
      const auth = await deps.credentials.auth();
      if (!auth) return null;
      const estate = (await deps.dbh.db.select().from(estates).where(eq(estates.id, repo.estateId)).limit(1))[0];
      if (!estate) return null;
      const [owner, name] = repo.fullName.split("/") as [string, string];
      const gh = await new InstallationClient(deps.cfg.GITHUB_API_URL, auth, estate.installationId).getIssue(owner, name, number);
      const user = gh.user as { login?: string; id?: number; type?: string } | null;
      return {
        issueId: null,
        title: gh.title,
        body: gh.body,
        author: user?.login ?? null,
        authorId: typeof user?.id === "number" ? user.id : null,
        authorIsBot: user?.type === "Bot" || isBotLogin(user?.login ?? null),
        parentIssueId: null,
      };
    } catch {
      return null;
    }
  };
}

async function factsOf(deps: AppDeps, repo: RepoRow, number: number, live: LiveIssueReader | null): Promise<IssueFacts | null> {
  const row = (
    await deps.dbh.db
      .select()
      .from(issues)
      .where(and(eq(issues.repoId, repo.id), eq(issues.number, number)))
      .limit(1)
  )[0];
  if (row) {
    return {
      issueId: row.id,
      title: row.title,
      body: row.body,
      author: row.author,
      authorId: null,
      authorIsBot: isBotLogin(row.author),
      parentIssueId: row.parentIssueId,
    };
  }
  return live ? live(repo, number) : null;
}

function refOf(repo: RepoRow, number: number, facts: IssueFacts | null): WorkRef {
  return { orgId: repo.orgId, estateId: repo.estateId, repo: repo.fullName, number, issueId: facts?.issueId ?? null, title: facts?.title ?? `${repo.fullName} issue` };
}

/** The Compass user who opened `repo#number` through Compass, newest first. */
async function openerOf(deps: AppDeps, orgId: string, repo: string, number: number): Promise<WorkOwner | null> {
  const row = (
    await deps.dbh.db
      .select({ id: users.id, login: users.login, name: users.name })
      .from(auditLog)
      .innerJoin(users, eq(users.id, auditLog.actorUserId))
      .where(and(eq(auditLog.action, "work.add"), eq(auditLog.orgId, orgId), sql`lower(${auditLog.target}) = lower(${`${repo}#${number}`})`))
      .orderBy(desc(auditLog.at))
      .limit(1)
  )[0];
  return row ?? null;
}

/**
 * The Compass member who took on `repo#number`: the newest claim whose maker
 * has not let it go since. A person who has left the org, or may only read it,
 * no longer counts.
 */
async function claimantOf(deps: AppDeps, orgId: string, repo: string, number: number): Promise<WorkOwner | null> {
  const rows = await deps.dbh.db
    .select({ id: users.id, login: users.login, name: users.name, action: auditLog.action })
    .from(auditLog)
    .innerJoin(users, eq(users.id, auditLog.actorUserId))
    .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.orgId, orgId)))
    .where(
      and(
        inArray(auditLog.action, [WORK_OWN, WORK_DISOWN]),
        eq(auditLog.orgId, orgId),
        ne(memberships.role, "viewer"),
        sql`lower(${auditLog.target}) = lower(${`${repo}#${number}`})`,
      ),
    )
    .orderBy(desc(auditLog.at));
  const seen = new Set<string>();
  for (const { action, ...who } of rows) {
    if (seen.has(who.id)) continue;
    seen.add(who.id);
    if (action === WORK_OWN) return who;
  }
  return null;
}

/** A GitHub author as a Compass member of the org: by GitHub user id first, else by login. */
async function memberFor(deps: AppDeps, orgId: string, author: string | null, authorId: number | null): Promise<WorkOwner | null> {
  const base = deps.dbh.db
    .select({ id: users.id, login: users.login, name: users.name })
    .from(users)
    .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.orgId, orgId)));
  if (authorId !== null) {
    const byId = (await base.where(eq(users.ghUserId, authorId)).limit(1))[0];
    if (byId) return byId;
  }
  if (!author) return null;
  const byLogin = (
    await deps.dbh.db
      .select({ id: users.id, login: users.login, name: users.name })
      .from(users)
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.orgId, orgId)))
      .where(sql`lower(${users.login}) = lower(${author})`)
      .limit(1)
  )[0];
  return byLogin ?? null;
}

export async function resolveWorkOwner(
  deps: AppDeps,
  fullName: string,
  number: number,
  opts: { live?: LiveIssueReader | null } = {},
): Promise<OwnerResolution> {
  const live = opts.live === undefined ? githubIssueReader(deps) : opts.live;
  const start = await repoByName(deps, fullName);
  if (!start) return { kind: "unknown-repo" };
  const firstFacts = await factsOf(deps, start, number, live);
  const issue = refOf(start, number, firstFacts);

  let repo = start;
  let n = number;
  let facts = firstFacts;
  const seen = new Set<string>();
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    seen.add(`${repo.id}#${n}`);
    let next: { repo: RepoRow; number: number } | null = null;
    if (facts?.parentIssueId) {
      const parent = (await deps.dbh.db.select({ repoId: issues.repoId, number: issues.number }).from(issues).where(eq(issues.id, facts.parentIssueId)).limit(1))[0];
      const parentRepo = parent ? await repoById(deps, parent.repoId) : null;
      if (parent && parentRepo) next = { repo: parentRepo, number: parent.number };
    }
    if (!next && facts) {
      const ref = parentRefFromBody(facts.body);
      if (ref) {
        const refRepo = ref.repo ? await repoByName(deps, ref.repo) : repo;
        if (refRepo) next = { repo: refRepo, number: ref.number };
      }
    }
    if (!next && facts) {
      const m = TITLE_PARENT.exec(facts.title);
      if (m) next = { repo, number: Number(m[1]) };
    }
    if (!next && facts) {
      const ref = filedFromRefFromBody(facts.body);
      if (ref) {
        const refRepo = ref.repo ? await repoByName(deps, ref.repo) : repo;
        if (refRepo) next = { repo: refRepo, number: ref.number };
      }
    }
    if (!next || seen.has(`${next.repo.id}#${next.number}`)) break;
    const nextFacts = await factsOf(deps, next.repo, next.number, live);
    if (!nextFacts) break; // the parent is nowhere to be read: the item itself is the root
    repo = next.repo;
    n = next.number;
    facts = nextFacts;
  }
  const root = refOf(repo, n, facts);

  const opener = await openerOf(deps, repo.orgId, repo.fullName, n);
  if (opener) return { kind: "owner", owner: opener, issue, root };
  const author = facts && !facts.authorIsBot ? await memberFor(deps, repo.orgId, facts.author, facts.authorId) : null;
  if (author) return { kind: "owner", owner: author, issue, root };
  const claimant =
    (await claimantOf(deps, repo.orgId, repo.fullName, n)) ??
    (issue.repo === root.repo && issue.number === root.number ? null : await claimantOf(deps, start.orgId, start.fullName, number));
  return claimant ? { kind: "owner", owner: claimant, issue, root } : { kind: "none", issue, root };
}

export type ClaimResult =
  | { kind: "unknown-repo" }
  | { kind: "taken"; owner: WorkOwner }
  | { kind: "yours"; resumed: number; needsToken: boolean };

/**
 * "Make it mine": the person takes on work that has no owner. Its waiting runs
 * start again when they have a token; otherwise they wait for that token, as
 * any work of theirs does.
 */
export async function claimWork(deps: AppDeps, person: WorkOwner, repo: string, number: number, log?: (msg: string) => void): Promise<ClaimResult> {
  const db = deps.dbh.db;
  const got = await resolveWorkOwner(deps, repo, number);
  if (got.kind === "unknown-repo") return got;
  if (got.kind === "owner" && got.owner.id !== person.id) return { kind: "taken", owner: got.owner };
  // The person's say is in this org: a root in another one stays as it is.
  const claimed = got.root.orgId === got.issue.orgId ? got.root : got.issue;
  if (got.kind === "none") {
    await db.insert(auditLog).values({
      orgId: claimed.orgId,
      actorUserId: person.id,
      action: WORK_OWN,
      target: `${claimed.repo}#${claimed.number}`,
      payload: { via: "compass" },
    });
  }
  // Every run of this work that was held for want of an owner is now theirs.
  const { root, issue } = got;
  await db
    .update(tokenWaits)
    .set({ userId: person.id, notifiedAt: new Date() })
    .where(
      and(
        isNull(tokenWaits.userId),
        eq(tokenWaits.orgId, issue.orgId),
        or(
          and(eq(tokenWaits.repo, issue.repo), eq(tokenWaits.issueNumber, issue.number)),
          ...(root.issueId ? [eq(tokenWaits.rootIssueId, root.issueId)] : []),
        ),
      ),
    );
  if (!(await personalTokenMeta(deps, person.id)).set) return { kind: "yours", resumed: 0, needsToken: true };
  return { kind: "yours", resumed: await resumeWaitsFor(deps, person.id, log), needsToken: false };
}

/* ------------------------------------ waiting work ------------------------------------ */

export function waitMessage(owner: { login: string; name: string | null } | null): string {
  return owner ? `Waiting for ${displayName(owner)} to add their subscription token` : "This work has no owner in Compass";
}

/**
 * Note that a run on this issue could not start for want of a token. One row
 * per issue: a repeat refreshes it. The owner is told once per wait — a
 * Decisions item always, and a Telegram message when they use it.
 */
export async function recordWait(
  deps: AppDeps,
  issue: WorkRef,
  root: WorkRef,
  owner: WorkOwner | null,
  log?: (msg: string) => void,
): Promise<void> {
  const db = deps.dbh.db;
  const prior = (await db.select().from(tokenWaits).where(and(eq(tokenWaits.repo, issue.repo), eq(tokenWaits.issueNumber, issue.number))).limit(1))[0];
  const now = new Date();
  const title = plainTitle(root.title) || plainTitle(issue.title) || issue.title;
  const values = {
    orgId: issue.orgId,
    repo: issue.repo,
    issueNumber: issue.number,
    issueId: issue.issueId,
    rootIssueId: root.issueId,
    userId: owner?.id ?? null,
    title,
    lastSeenAt: now,
  };
  let notify = false;
  if (!prior) {
    await db.insert(tokenWaits).values({ ...values, firstSeenAt: now }).onConflictDoNothing();
    notify = Boolean(owner);
  } else {
    const changed = prior.userId !== (owner?.id ?? null);
    await db
      .update(tokenWaits)
      .set({ ...values, ...(changed ? { notifiedAt: null, firstSeenAt: now } : {}) })
      .where(eq(tokenWaits.id, prior.id));
    notify = Boolean(owner) && (changed || !prior.notifiedAt);
  }
  if (!notify || !owner) return;
  // Claim the notice before sending, so two runs waiting at once tell the owner once.
  const claimed = await db
    .update(tokenWaits)
    .set({ notifiedAt: now })
    .where(and(eq(tokenWaits.repo, issue.repo), eq(tokenWaits.issueNumber, issue.number), sql`${tokenWaits.notifiedAt} is null`))
    .returning({ id: tokenWaits.id });
  if (claimed.length === 0) return;
  await tellOnTelegram(deps, owner.id, title).catch((err: unknown) => log?.(`telegram notice failed: ${(err as Error).message}`));
}

async function tellOnTelegram(deps: AppDeps, userId: string, title: string): Promise<void> {
  if (!telegramEnabled(deps)) return;
  const link = (await deps.dbh.db.select().from(telegramLinks).where(eq(telegramLinks.userId, userId)).limit(1))[0];
  if (!link || link.paused) return;
  const origin = deps.cfg.PUBLIC_ORIGIN.replace(/\/+$/, "");
  await telegramApi(deps).sendMessage(
    link.chatId,
    `<b>${esc(title)}</b> is waiting for your subscription token.\n\nThe factory runs your work on your own Claude token. Add it in Compass: ${esc(`${origin}/token`)}`,
  );
}

/** The run on this issue has its token: it no longer waits. */
export async function clearWait(deps: AppDeps, repo: string, number: number): Promise<void> {
  await deps.dbh.db.delete(tokenWaits).where(and(eq(tokenWaits.repo, repo), eq(tokenWaits.issueNumber, number)));
}

/** A person's waiting work, newest first, for their Decisions. */
export async function waitsFor(deps: AppDeps, userId: string) {
  return deps.dbh.db
    .select({
      id: tokenWaits.id,
      repo: tokenWaits.repo,
      title: tokenWaits.title,
      issueId: tokenWaits.issueId,
      rootIssueId: tokenWaits.rootIssueId,
      since: tokenWaits.firstSeenAt,
    })
    .from(tokenWaits)
    .where(eq(tokenWaits.userId, userId))
    .orderBy(desc(tokenWaits.lastSeenAt));
}

/**
 * The person saved a token: their waiting work stops waiting, and each run is
 * asked to start again through the orchestrator's dispatch, with the role the
 * orchestrator recorded for the wait. Best-effort: anything not resumed here
 * is picked up by the orchestrator's own reconcile sweep.
 */
export async function resumeWaitsFor(deps: AppDeps, userId: string, log?: (msg: string) => void): Promise<number> {
  const db = deps.dbh.db;
  const rows = await db.delete(tokenWaits).where(eq(tokenWaits.userId, userId)).returning();
  let resumed = 0;
  for (const w of rows) {
    try {
      const org = (await db.select({ orchestrator: orgs.orchestrator }).from(orgs).where(eq(orgs.id, w.orgId)).limit(1))[0];
      if (!org || githubActionsEnabled(org.orchestrator)) continue;
      const repo = await repoByName(deps, w.repo);
      if (!repo) continue;
      const got = await fetchOrchestratorRuns(deps.cfg, { repo: w.repo, issue: w.issueNumber });
      if ("error" in got) continue;
      const role = waitingRole(got.runs);
      if (!role) continue;
      const [owner, name] = repo.fullName.split("/") as [string, string];
      const res = await startFactoryRole(deps, { orgId: repo.orgId, estateId: repo.estateId, owner, repo: name, issue: w.issueNumber, role });
      if (res.dispatchError) log?.(`resume ${w.repo} issue ${w.issueNumber}: ${res.dispatchError}`);
      else resumed++;
    } catch (err) {
      log?.(`resume ${w.repo} issue ${w.issueNumber} failed: ${(err as Error).message}`);
    }
  }
  return resumed;
}

/** The role of the newest run the orchestrator held back for want of a token, if that is the newest run. */
export function waitingRole(runs: unknown[]): string | null {
  const list = runs
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === "object")
    .map((r) => ({
      role: typeof r.role === "string" ? r.role : null,
      at: String(r.started_at ?? r.created_at ?? r.finished_at ?? ""),
      outcome: [r.outcome, r.status, r.state, r.result].filter((x) => typeof x === "string").join(" "),
    }))
    .sort((a, b) => b.at.localeCompare(a.at));
  const newest = list[0];
  if (!newest?.role || !/token/i.test(newest.outcome)) return null;
  return newest.role;
}
