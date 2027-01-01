import { memberships, plannerItemProjects, plannerItems, projectMembers, projects } from "@console/db";
import { and, eq, exists, inArray, notExists, or, sql, type SQL } from "drizzle-orm";
import { canWrite, isAdmin, type AppDeps, type OrgRole, type RequestCtx } from "./context.js";

/**
 * Who sees what in the planner. An item is in one or more projects, and a
 * person sees the items of the projects they were added to (Settings,
 * People). Owners and admins see every project of their organisation, and the
 * items that are in no project, so that they can place them. The role still
 * decides who may write: a viewer in a project reads it.
 *
 * Every planner query goes through `where`; an item outside it answers 404,
 * so its existence is not revealed.
 */
export interface PlannerScope {
  /** The caller's role per organisation in scope. */
  orgs: Array<{ id: string; role: string }>;
  /** Organisations the caller owns or administers. */
  adminOrgIds: string[];
  /** The projects the caller may see, by name. */
  projects: Array<{ id: string; name: string; orgId: string; canWrite: boolean }>;
  /** Narrows `planner_items` to what the caller may see. */
  where: SQL;
}

const NOTHING = sql`false`;

/** Items in at least one of `projectIds`. */
export function inProjects(deps: AppDeps, projectIds: string[]): SQL {
  if (projectIds.length === 0) return NOTHING;
  return exists(
    deps.dbh.db
      .select({ one: plannerItemProjects.itemId })
      .from(plannerItemProjects)
      .where(and(eq(plannerItemProjects.itemId, plannerItems.id), inArray(plannerItemProjects.projectId, projectIds))),
  );
}

/** Items in no project. */
export function inNoProject(deps: AppDeps): SQL {
  return notExists(
    deps.dbh.db.select({ one: plannerItemProjects.itemId }).from(plannerItemProjects).where(eq(plannerItemProjects.itemId, plannerItems.id)),
  );
}

export async function plannerScope(deps: AppDeps, ctx: RequestCtx, orgIds: string[] = ctx.orgIds): Promise<PlannerScope> {
  const { db } = deps.dbh;
  if (orgIds.length === 0) return { orgs: [], adminOrgIds: [], projects: [], where: NOTHING };
  const orgs = await db
    .select({ id: memberships.orgId, role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.userId, ctx.userId), inArray(memberships.orgId, orgIds)));
  const roleOf = new Map(orgs.map((o) => [o.id, o.role as OrgRole]));
  const adminOrgIds = orgs.filter((o) => isAdmin(o.role as OrgRole)).map((o) => o.id);
  const added = new Set(
    (await db.select({ id: projectMembers.projectId }).from(projectMembers).where(eq(projectMembers.userId, ctx.userId))).map((r) => r.id),
  );
  const all = await db
    .select({ id: projects.id, name: projects.name, orgId: projects.orgId })
    .from(projects)
    .where(inArray(projects.orgId, orgIds))
    .orderBy(projects.name);
  const seen = all
    .filter((p) => roleOf.has(p.orgId) && (adminOrgIds.includes(p.orgId) || added.has(p.id)))
    .map((p) => ({ ...p, canWrite: canWrite(roleOf.get(p.orgId) ?? null) }));
  const mine = inProjects(deps, seen.map((p) => p.id));
  return {
    orgs,
    adminOrgIds,
    projects: seen,
    where: and(inArray(plannerItems.orgId, orgIds), adminOrgIds.length > 0 ? or(inArray(plannerItems.orgId, adminOrgIds), mine) : mine)!,
  };
}
