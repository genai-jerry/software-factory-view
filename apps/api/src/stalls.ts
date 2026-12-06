import { comments, pullRequests } from "@console/db";
import { and, eq, inArray, or } from "drizzle-orm";
import type { AppDeps } from "./context.js";
import { AGENT_MARK, extractListedQuestions, isRoleComment, visiblePart } from "./questions.js";

/**
 * What an epic is quietly stuck on, read from projections that already
 * exist. Three things a person could not see on the work item page:
 *
 * - a question the factory put on the epic itself without labelling it
 *   `factory:blocked` (the Dispatcher does this), so no "Needs an answer"
 *   box appeared;
 * - a task the factory stopped re-running (the orchestrator's repeat guard
 *   posts `<!-- factory-repeat-stop -->` and starts nothing by itself after);
 * - a green task whose pull request is not on the epic's branch while the
 *   epic has one, so the merge the board promised is never going to happen.
 */

/** The orchestrator's repeat guard (claude-software-factory guards.py). */
export const REPEAT_STOP_MARK = "<!-- factory-repeat-stop -->";

export interface CommentFact {
  body: string;
  author: string | null;
  isAgent: boolean;
  at: Date;
  htmlUrl?: string;
}

/** A person's comment: not the factory, and not some other bot. */
function isHuman(c: CommentFact): boolean {
  if (c.isAgent || c.body.includes(AGENT_MARK)) return false;
  return !(c.author ?? "").endsWith("[bot]");
}

function isAgent(c: CommentFact): boolean {
  return c.isAgent || c.body.includes(AGENT_MARK);
}

/** Newest first, without mutating the caller's list. */
function newestFirst(list: CommentFact[]): CommentFact[] {
  return [...list].sort((a, b) => b.at.getTime() - a.at.getTime());
}

export interface OpenQuestions {
  questions: string[];
  at: string;
  htmlUrl: string | null;
}

/**
 * The factory's newest word on an issue, when it ends in a `Questions for
 * you:` list that no person has answered since. A run-started line (`▶ …`)
 * is skipped: it says a run began, not what it asked.
 */
export function openQuestionsOf(list: CommentFact[]): OpenQuestions | null {
  for (const c of newestFirst(list)) {
    if (isHuman(c)) return null;
    if (!isAgent(c)) continue;
    if (visiblePart(c.body).trim().startsWith("▶")) continue;
    const questions = extractListedQuestions(c.body);
    return questions.length ? { questions, at: c.at.toISOString(), htmlUrl: c.htmlUrl ?? null } : null;
  }
  return null;
}

export type TaskHalt =
  | {
      kind: "repeat-stop";
      /** The role the factory stopped re-running (release, reviewer, qa…). */
      role: string | null;
      /** What that role last asked, when it left a list. */
      questions: string[];
      at: string;
    }
  | {
      kind: "off-epic";
      /** The branch the task's pull request goes to instead. */
      base: string;
      prUrl: string;
    };

/**
 * The factory's newest comment on the task is its repeat stop: nothing
 * starts the role here again until a person does. Any later factory comment
 * (a restarted run's start line, a new role comment) lifts it.
 */
export function repeatStopOf(list: CommentFact[]): Extract<TaskHalt, { kind: "repeat-stop" }> | null {
  const sorted = newestFirst(list);
  const newest = sorted.find(isAgent);
  if (!newest || !newest.body.includes(REPEAT_STOP_MARK)) return null;
  const role = /re-running the \*\*([a-z_-]+)\*\*/i.exec(newest.body)?.[1]?.toLowerCase() ?? null;
  let questions: string[] = [];
  for (const c of sorted) {
    if (c === newest || !isAgent(c) || c.body.includes(REPEAT_STOP_MARK)) continue;
    if (c.at.getTime() > newest.at.getTime()) continue;
    const listed = extractListedQuestions(c.body);
    if (listed.length) {
      questions = listed;
      break;
    }
    if (isRoleComment(c.body)) break;
  }
  return { kind: "repeat-stop", role, questions, at: newest.at.toISOString() };
}

export function epicBranchOf(epicNumber: number): string {
  return `factory/epic-${epicNumber}`;
}

interface TaskRef {
  id: string;
  repoId: string;
  number: number;
  open: boolean;
  factoryState: string | null;
  running: boolean;
}

/**
 * Halts for the epic's tasks, keyed by task id. Two batched reads: the
 * tasks' agent and human comments, and the pull requests of the tasks and the
 * epic (the factory ties a PR to its issue through the branch name).
 */
export async function loadTaskHalts(
  deps: AppDeps,
  epic: { id: string; repoId: string; number: number },
  tasks: TaskRef[],
): Promise<Map<string, TaskHalt>> {
  const { db } = deps.dbh;
  const out = new Map<string, TaskHalt>();
  const live = tasks.filter((t) => t.open && !t.running);
  if (live.length === 0) return out;

  const rows = await db
    .select({ issueId: comments.issueId, body: comments.body, author: comments.author, isAgent: comments.isAgent, at: comments.ghCreatedAt })
    .from(comments)
    .where(inArray(comments.issueId, live.map((t) => t.id)));
  const byIssue = new Map<string, CommentFact[]>();
  for (const r of rows) byIssue.set(r.issueId, [...(byIssue.get(r.issueId) ?? []), r]);
  for (const t of live) {
    const stop = repeatStopOf(byIssue.get(t.id) ?? []);
    if (stop) out.set(t.id, stop);
  }

  // A green task waits for its merge onto the epic branch. When the epic has
  // a branch (some PR of this epic goes to it) and the task's open PR goes
  // somewhere else, that merge is not the factory's to make.
  const green = live.filter((t) => t.factoryState === "factory:ready-to-ship" && !out.has(t.id));
  if (green.length === 0) return out;
  const branch = epicBranchOf(epic.number);
  const pairs = [{ repoId: epic.repoId, number: epic.number }, ...tasks.map((t) => ({ repoId: t.repoId, number: t.number }))];
  const prs = await db
    .select({ repoId: pullRequests.repoId, issueNumber: pullRequests.issueNumber, baseRef: pullRequests.baseRef, state: pullRequests.state, htmlUrl: pullRequests.htmlUrl })
    .from(pullRequests)
    .where(or(...pairs.map((p) => and(eq(pullRequests.repoId, p.repoId), eq(pullRequests.issueNumber, p.number)))));
  if (!prs.some((p) => p.baseRef === branch)) return out;
  for (const t of green) {
    const open = prs.filter((p) => p.repoId === t.repoId && p.issueNumber === t.number && p.state === "open");
    if (open.length === 0 || open.some((p) => p.baseRef === branch)) continue;
    out.set(t.id, { kind: "off-epic", base: open[0]!.baseRef, prUrl: open[0]!.htmlUrl });
  }
  return out;
}

/** The epic's own open questions: its comments, newest decides. */
export async function loadEpicQuestions(deps: AppDeps, epicId: string): Promise<OpenQuestions | null> {
  const rows = await deps.dbh.db
    .select({ body: comments.body, author: comments.author, isAgent: comments.isAgent, at: comments.ghCreatedAt, htmlUrl: comments.htmlUrl })
    .from(comments)
    .where(eq(comments.issueId, epicId));
  return openQuestionsOf(rows);
}
