import { eq } from "drizzle-orm";
import type { Db } from "./index.js";
import {
  plannerComments,
  plannerItems,
  type PlannerKind,
  type PlannerPriority,
  type PlannerStatus,
} from "./schema.js";

/**
 * The planner's code lists and its one status mover (openspec
 * 210-compass-planner, design "Shared status helper"). The API moves statuses
 * by hand and when a conversation starts; the worker moves them when the
 * linked issue closes. Both depend on @console/db, so the move lives here and
 * every caller logs the change the same way (design D2).
 */

export type { PlannerKind, PlannerPriority, PlannerStatus };

/** In display order; `rank` is the sort key (lower first). */
export const PLANNER_KINDS: ReadonlyArray<{ code: PlannerKind; label: string; rank: number }> = [
  { code: "idea", label: "Idea", rank: 0 },
  { code: "bug", label: "Bug", rank: 1 },
  { code: "query", label: "Query", rank: 2 },
];

/** Urgent first. */
export const PLANNER_PRIORITIES: ReadonlyArray<{ code: PlannerPriority; label: string; rank: number }> = [
  { code: "urgent", label: "Urgent", rank: 0 },
  { code: "high", label: "High", rank: 1 },
  { code: "medium", label: "Medium", rank: 2 },
  { code: "low", label: "Low", rank: 3 },
];

/** Lifecycle order. */
export const PLANNER_STATUSES: ReadonlyArray<{ code: PlannerStatus; label: string; rank: number }> = [
  { code: "new", label: "New", rank: 0 },
  { code: "shaping", label: "Shaping", rank: 1 },
  { code: "in_progress", label: "In progress", rank: 2 },
  { code: "needs_confirmation", label: "Needs confirmation", rank: 3 },
  { code: "closed", label: "Closed", rank: 4 },
];

export function isPlannerKind(v: unknown): v is PlannerKind {
  return PLANNER_KINDS.some((k) => k.code === v);
}
export function isPlannerPriority(v: unknown): v is PlannerPriority {
  return PLANNER_PRIORITIES.some((p) => p.code === v);
}
export function isPlannerStatus(v: unknown): v is PlannerStatus {
  return PLANNER_STATUSES.some((s) => s.code === v);
}

export function plannerStatusLabel(code: PlannerStatus): string {
  return PLANNER_STATUSES.find((s) => s.code === code)?.label ?? code;
}

/** Who or what moved the status: a person, or the linked work (`owner/repo#n`). */
export type PlannerStatusCause = { kind: "person"; userId: string; name: string } | { kind: "work"; name: string };

/**
 * Moves an item to `to` and writes one `status` entry in its log, in one
 * transaction. `extra` carries columns that change with the move (a linked
 * conversation, a seen close). A move to the status the item already has
 * writes no log entry; with no `extra` it writes nothing at all.
 */
export async function movePlannerStatus(
  db: Db,
  item: { id: string; orgId: string; status: PlannerStatus },
  to: PlannerStatus,
  cause: PlannerStatusCause,
  extra?: Partial<typeof plannerItems.$inferInsert>,
): Promise<void> {
  const changed = item.status !== to;
  const hasExtra = extra !== undefined && Object.keys(extra).length > 0;
  if (!changed && !hasExtra) return;
  await db.transaction(async (tx) => {
    await tx
      .update(plannerItems)
      .set({ ...(extra ?? {}), status: to, updatedAt: new Date() })
      .where(eq(plannerItems.id, item.id));
    if (!changed) return;
    await tx.insert(plannerComments).values({
      orgId: item.orgId,
      itemId: item.id,
      entry: "status",
      authorKind: cause.kind,
      authorUserId: cause.kind === "person" ? cause.userId : null,
      authorName: cause.name,
      body: `Status: ${plannerStatusLabel(item.status)} → ${plannerStatusLabel(to)}`,
      fromStatus: item.status,
      toStatus: to,
    });
  });
}
