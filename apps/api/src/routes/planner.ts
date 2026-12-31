import { randomUUID } from "node:crypto";
import {
  PLANNER_KINDS,
  PLANNER_PRIORITIES,
  auditLog,
  movePlannerStatus,
  PLANNER_STATUSES,
  isPlannerKind,
  isPlannerPriority,
  isPlannerStatus,
  memberships,
  plannerComments,
  plannerItems,
  projects,
  repos,
  shapeConversations,
  users,
  type PlannerKind,
  type PlannerPriority,
  type PlannerStatus,
} from "@console/db";
import type { Db } from "@console/db";
import { and, asc, count, eq, inArray, ne, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import { canWrite, isAdmin, orgRole, requireAuth, type AppDeps, type OrgRole, type RequestCtx } from "../context.js";
import { IMPORT_AUTHOR, parseCsv, readSheet } from "../planner-csv.js";

/**
 * The planner — an organisation's own list of ideas, bugs and queries, kept
 * in Compass before (and while) they become factory work (openspec
 * 210-compass-planner). This module is the list, add and edit half of the
 * API (design "API contract", Task 2), its comments, status by hand and
 * delete (Task 3), and the CSV import of a sheet tab (Task 9).
 * `plannerGrounding` is what a conversation started from an item reads about
 * it (Task 6, design D6).
 *
 * Every query is scoped to the caller's organisations with a WHERE clause.
 * An item of another organisation answers 404, never 403, so its existence is
 * not revealed. Viewers read; owners, admins and members write (design D3).
 */

const VIEWER_REFUSED = "viewers can read the planner but not change it";
const NOT_FOUND = "item not found";
const TITLE_REQUIRED = "the title is required";
const ADMIN_ONLY = "only an admin or owner can do this";
const COMMENT_REQUIRED = "write a comment first";
const MAX_COMMENT = 10_000;
const MAX_TITLE = 500;
const MAX_AREA = 200;
/** Design D10: one tab's CSV as text in a JSON body, up to 2 MB, at most 2 000 data rows. */
const IMPORT_BODY_LIMIT = 2 * 1024 * 1024;
const MAX_IMPORT_ROWS = 2000;
const INSERT_CHUNK = 500;

const SORTS = ["priority", "status", "reported"] as const;
type PlannerSort = (typeof SORTS)[number];

export interface PlannerItemDto {
  id: string;
  orgId: string;
  projectId: string | null;
  projectName: string | null;
  area: string;
  title: string;
  kind: PlannerKind;
  priority: PlannerPriority;
  status: PlannerStatus;
  reportedBy: string;
  reportedOn: string;
  sheetNumber: string | null;
  conversation: { id: string; kind: "shape" | "investigate" | "tests" | "sim-run"; title: string; startedBy: string; mine: boolean } | null;
  issue: { url: string; number: number; repo: string } | null;
  commentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PlannerGroup {
  projectId: string | null;
  projectName: string | null;
  areas: Array<{ area: string; items: PlannerItemDto[] }>;
}

export interface PlannerCommentDto {
  id: string;
  entry: "comment" | "status";
  authorKind: "person" | "import" | "work";
  author: string;
  body: string;
  fromStatus: PlannerStatus | null;
  toStatus: PlannerStatus | null;
  createdAt: string;
}

function toCommentDto(c: typeof plannerComments.$inferSelect): PlannerCommentDto {
  return {
    id: c.id,
    entry: c.entry,
    authorKind: c.authorKind,
    author: c.authorName,
    body: c.body,
    fromStatus: c.fromStatus,
    toStatus: c.toStatus,
    createdAt: c.createdAt.toISOString(),
  };
}

/** An item's log, oldest first (design Task 3: ordered by `created_at, ordinal`). */
async function loadComments(deps: AppDeps, ctx: RequestCtx, itemId: string): Promise<PlannerCommentDto[]> {
  const rows = await deps.dbh.db
    .select()
    .from(plannerComments)
    .where(and(eq(plannerComments.itemId, itemId), inArray(plannerComments.orgId, ctx.orgIds)))
    .orderBy(asc(plannerComments.createdAt), asc(plannerComments.ordinal));
  return rows.map(toCommentDto);
}

/** The signed-in person's display name, as the log and "reported by" record it. */
async function myName(deps: AppDeps, ctx: RequestCtx): Promise<string> {
  const me = (await deps.dbh.db.select({ name: users.name, login: users.login }).from(users).where(eq(users.id, ctx.userId)).limit(1))[0];
  return me?.name || me?.login || ctx.login;
}

const starter = alias(users, "planner_conversation_starter");

/** Items with everything the DTO shows, for the given conditions (always org-scoped by the caller). */
async function loadItems(deps: AppDeps, ctx: RequestCtx, where: SQL | undefined): Promise<PlannerItemDto[]> {
  const db = deps.dbh.db;
  const rows = await db
    .select({
      item: plannerItems,
      projectName: projects.name,
      convId: shapeConversations.id,
      convKind: shapeConversations.kind,
      convTitle: shapeConversations.title,
      convUserId: shapeConversations.userId,
      starterLogin: starter.login,
      starterName: starter.name,
      issueRepo: repos.fullName,
    })
    .from(plannerItems)
    .leftJoin(projects, and(eq(projects.id, plannerItems.projectId), eq(projects.orgId, plannerItems.orgId)))
    .leftJoin(shapeConversations, eq(shapeConversations.id, plannerItems.conversationId))
    .leftJoin(starter, eq(starter.id, plannerItems.conversationUserId))
    .leftJoin(repos, eq(repos.id, plannerItems.issueRepoId))
    .where(where);
  if (rows.length === 0) return [];
  const counts = await db
    .select({ itemId: plannerComments.itemId, n: count() })
    .from(plannerComments)
    .where(
      and(
        inArray(plannerComments.orgId, ctx.orgIds),
        inArray(
          plannerComments.itemId,
          rows.map((r) => r.item.id),
        ),
      ),
    )
    .groupBy(plannerComments.itemId);
  const countOf = new Map(counts.map((c) => [c.itemId, Number(c.n)]));
  return rows.map((r) => {
    const it = r.item;
    return {
      id: it.id,
      orgId: it.orgId,
      projectId: r.projectName === null ? null : it.projectId,
      projectName: r.projectName,
      area: it.area,
      title: it.title,
      kind: it.kind,
      priority: it.priority,
      status: it.status,
      reportedBy: it.reportedBy,
      reportedOn: it.reportedOn,
      sheetNumber: it.sheetNumber,
      conversation:
        r.convId && r.convKind && r.convTitle !== null
          ? {
              id: r.convId,
              kind: r.convKind,
              title: r.convTitle,
              startedBy: r.starterName || r.starterLogin || "someone",
              mine: r.convUserId === ctx.userId,
            }
          : null,
      issue:
        it.issueUrl && it.issueNumber !== null
          ? { url: it.issueUrl, number: it.issueNumber, repo: r.issueRepo ?? "" }
          : null,
      commentCount: countOf.get(it.id) ?? 0,
      createdAt: it.createdAt.toISOString(),
      updatedAt: it.updatedAt.toISOString(),
    };
  });
}

async function loadItem(deps: AppDeps, ctx: RequestCtx, id: string): Promise<PlannerItemDto | null> {
  if (!isUuid(id)) return null;
  const found = await loadItems(deps, ctx, and(eq(plannerItems.id, id), inArray(plannerItems.orgId, ctx.orgIds)));
  return found[0] ?? null;
}

const priorityRank = new Map(PLANNER_PRIORITIES.map((p) => [p.code, p.rank]));
const statusRank = new Map(PLANNER_STATUSES.map((s) => [s.code, s.rank]));

/** Newest reported first, then title — the tie-break every sort shares. */
function byReportedThenTitle(a: PlannerItemDto, b: PlannerItemDto): number {
  if (a.reportedOn !== b.reportedOn) return a.reportedOn < b.reportedOn ? 1 : -1;
  return a.title.localeCompare(b.title);
}

export function comparePlannerItems(sort: PlannerSort): (a: PlannerItemDto, b: PlannerItemDto) => number {
  return (a, b) => {
    if (sort === "priority") {
      const d = (priorityRank.get(a.priority) ?? 99) - (priorityRank.get(b.priority) ?? 99);
      if (d !== 0) return d;
    } else if (sort === "status") {
      const d = (statusRank.get(a.status) ?? 99) - (statusRank.get(b.status) ?? 99);
      if (d !== 0) return d;
    }
    return byReportedThenTitle(a, b);
  };
}

/**
 * Projects by name with "No project" last, areas by name with "No area" last,
 * items by the chosen sort. Done in TypeScript (design "Grouping and sort"):
 * it avoids raw SQL and is cheap at the size of a planning sheet.
 */
export function groupPlannerItems(items: PlannerItemDto[], sort: PlannerSort): PlannerGroup[] {
  const byProject = new Map<string, { projectId: string | null; projectName: string | null; areas: Map<string, PlannerItemDto[]> }>();
  for (const it of items) {
    const key = it.projectId ?? "";
    let g = byProject.get(key);
    if (!g) {
      g = { projectId: it.projectId, projectName: it.projectName, areas: new Map() };
      byProject.set(key, g);
    }
    const list = g.areas.get(it.area) ?? [];
    list.push(it);
    g.areas.set(it.area, list);
  }
  const lastWhenEmpty = (a: string, b: string) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b));
  const cmp = comparePlannerItems(sort);
  return [...byProject.values()]
    .sort((a, b) => lastWhenEmpty(a.projectName ?? "", b.projectName ?? ""))
    .map((g) => ({
      projectId: g.projectId,
      projectName: g.projectName,
      areas: [...g.areas.entries()]
        .sort(([a], [b]) => lastWhenEmpty(a, b))
        .map(([area, list]) => ({ area, items: list.sort(cmp) })),
    }));
}

/** The most of an item's log a conversation is given as background (design Task 6). */
export const MAX_PLANNER_CONTEXT = 8_000;

/**
 * What a conversation started from a planner item is told about it on every
 * cold start (design D6): the item's title, kind, priority and area, then its
 * comment log — people's comments and the sheet's lines, oldest first, status
 * changes left out. Read live, so the session sees comments added since the
 * conversation began. The oldest lines go first when the block is too long.
 * Empty when the item is gone (deleted) or not in `orgId`.
 */
export async function plannerGrounding(db: Db, orgId: string, itemId: string, max = MAX_PLANNER_CONTEXT): Promise<string> {
  const item = (
    await db
      .select({ title: plannerItems.title, kind: plannerItems.kind, priority: plannerItems.priority, area: plannerItems.area })
      .from(plannerItems)
      .where(and(eq(plannerItems.id, itemId), eq(plannerItems.orgId, orgId)))
      .limit(1)
  )[0];
  if (!item) return "";
  const log = await db
    .select({ author: plannerComments.authorName, body: plannerComments.body, createdAt: plannerComments.createdAt })
    .from(plannerComments)
    .where(and(eq(plannerComments.itemId, itemId), eq(plannerComments.orgId, orgId), eq(plannerComments.entry, "comment")))
    .orderBy(asc(plannerComments.createdAt), asc(plannerComments.ordinal));
  const label = <T extends string>(list: ReadonlyArray<{ code: T; label: string }>, code: T) => list.find((x) => x.code === code)?.label ?? code;
  const head = [
    "This conversation started from a planner item:",
    `Title: ${item.title}`,
    `Kind: ${label(PLANNER_KINDS, item.kind)}. Priority: ${label(PLANNER_PRIORITIES, item.priority)}.${item.area ? ` Area: ${item.area}.` : ""}`,
  ].join("\n");
  const lines = log.map((c) => `- ${c.createdAt.toISOString().slice(0, 10)} ${c.author}: ${c.body.replace(/\s+/g, " ").trim()}`);
  const render = (trimmed: boolean) =>
    lines.length === 0 ? `${head}\nComments: none yet.` : `${head}\nComments, oldest first${trimmed ? " (older ones left out)" : ""}:\n${lines.join("\n")}`;
  let trimmed = false;
  let out = render(false);
  while (out.length > max && lines.length > 0) {
    lines.shift();
    trimmed = true;
    out = render(trimmed);
  }
  return out.length > max ? out.slice(0, max) : out;
}

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/** Today's date in UTC as `YYYY-MM-DD` (design Task 2). */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** A project id that belongs to `orgId`, or null when it does not. */
async function projectInOrg(deps: AppDeps, orgId: string, projectId: string): Promise<boolean> {
  if (!isUuid(projectId)) return false;
  const rows = await deps.dbh.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)))
    .limit(1);
  return rows.length > 0;
}

type FieldError = { code: number; error: string };

/** Hand validation of the editable fields (profile convention: no second body-validation style). */
function checkFields(body: Record<string, unknown>, creating: boolean): FieldError | null {
  if (creating || "title" in body) {
    if (typeof body.title !== "string" || body.title.trim() === "") return { code: 400, error: TITLE_REQUIRED };
    if (body.title.trim().length > MAX_TITLE) return { code: 400, error: `the title is longer than ${MAX_TITLE} characters` };
  }
  if ((creating || "kind" in body) && !isPlannerKind(body.kind)) return { code: 400, error: "kind must be idea, bug or query" };
  if (body.priority !== undefined && !isPlannerPriority(body.priority)) {
    return { code: 400, error: "priority must be urgent, high, medium or low" };
  }
  if (body.area !== undefined && body.area !== null) {
    if (typeof body.area !== "string") return { code: 400, error: "area must be text" };
    if (body.area.trim().length > MAX_AREA) return { code: 400, error: `the area is longer than ${MAX_AREA} characters` };
  }
  if (body.projectId !== undefined && body.projectId !== null && typeof body.projectId !== "string") {
    return { code: 400, error: "projectId must be a project id" };
  }
  return null;
}

export function registerPlannerRoutes(app: FastifyInstance, deps: AppDeps): void {
  /** The list: grouped by project then area, closed items left out unless asked for. */
  app.get<{ Querystring: { status?: string; sort?: string; orgId?: string } }>("/api/planner", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const status = req.query.status ?? "open";
    if (status !== "open" && status !== "all" && !isPlannerStatus(status)) {
      return reply.code(400).send({ error: "status must be open, all or one of the five statuses" });
    }
    const sort = (req.query.sort ?? "priority") as PlannerSort;
    if (!SORTS.includes(sort)) return reply.code(400).send({ error: "sort must be priority, status or reported" });
    let orgIds = ctx.orgIds;
    if (req.query.orgId !== undefined) {
      if (!ctx.orgIds.includes(req.query.orgId)) return reply.code(404).send({ error: "organisation not found" });
      orgIds = [req.query.orgId];
    }

    const conds: SQL[] = [inArray(plannerItems.orgId, orgIds)];
    if (status === "open") conds.push(ne(plannerItems.status, "closed"));
    else if (status !== "all") conds.push(eq(plannerItems.status, status));
    const items = await loadItems(deps, ctx, and(...conds));

    const roles = await deps.dbh.db
      .select({ id: memberships.orgId, role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.userId, ctx.userId), inArray(memberships.orgId, orgIds)));
    return { orgs: roles, groups: groupPlannerItems(items, sort) };
  });

  /** One item with its comment log, oldest first. */
  app.get<{ Params: { id: string } }>("/api/planner/:id", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const item = await loadItem(deps, ctx, req.params.id);
    if (!item) return reply.code(404).send({ error: NOT_FOUND });
    const role = await orgRole(deps, ctx, item.orgId);
    const comments = await loadComments(deps, ctx, item.id);
    return { item, comments, role };
  });

  /** Add: status New, reported by the signed-in person, today's date (spec "Adding a bug"). */
  app.post<{ Body: Record<string, unknown> }>("/api/planner", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (body.orgId !== undefined && typeof body.orgId !== "string") return reply.code(400).send({ error: "orgId must be an organisation id" });
    const bad = checkFields(body, true);
    if (bad) return reply.code(bad.code).send({ error: bad.error });

    const projectId = typeof body.projectId === "string" && body.projectId !== "" ? body.projectId : null;
    let orgId: string;
    if (typeof body.orgId === "string") {
      if (!ctx.orgIds.includes(body.orgId)) return reply.code(404).send({ error: "organisation not found" });
      orgId = body.orgId;
    } else if (projectId) {
      // The project's organisation, among the caller's.
      const rows = isUuid(projectId)
        ? await deps.dbh.db
            .select({ orgId: projects.orgId })
            .from(projects)
            .where(and(eq(projects.id, projectId), inArray(projects.orgId, ctx.orgIds)))
            .limit(1)
        : [];
      if (!rows[0]) return reply.code(404).send({ error: "project not found" });
      orgId = rows[0].orgId;
    } else {
      orgId = ctx.orgIds[0]!;
    }

    const role = await orgRole(deps, ctx, orgId);
    if (!canWrite(role)) return reply.code(403).send({ error: VIEWER_REFUSED });
    if (projectId && !(await projectInOrg(deps, orgId, projectId))) return reply.code(404).send({ error: "project not found" });

    const inserted = await deps.dbh.db
      .insert(plannerItems)
      .values({
        orgId,
        projectId,
        area: typeof body.area === "string" ? body.area.trim() : "",
        title: (body.title as string).trim(),
        kind: body.kind as PlannerKind,
        priority: isPlannerPriority(body.priority) ? body.priority : "medium",
        status: "new",
        reportedBy: await myName(deps, ctx),
        reportedByUserId: ctx.userId,
        reportedOn: todayUtc(),
      })
      .returning({ id: plannerItems.id });
    const item = await loadItem(deps, ctx, inserted[0]!.id);
    return reply.code(201).send({ item });
  });

  /**
   * Import one tab of the planning sheet (spec "One-time CSV import of the
   * planning sheet", design Task 9). Admins and owners only; the role is
   * checked before the file is read. The import only inserts — it never reads
   * an existing item for update — and every good row goes in one transaction
   * (D10), so a failure part way adds nothing.
   */
  app.post<{ Body: Record<string, unknown> }>("/api/planner/import", { bodyLimit: IMPORT_BODY_LIMIT }, async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (body.orgId !== undefined && typeof body.orgId !== "string") return reply.code(400).send({ error: "orgId must be an organisation id" });
    if (body.projectId !== undefined && body.projectId !== null && typeof body.projectId !== "string") {
      return reply.code(400).send({ error: "projectId must be a project id" });
    }
    const projectId = typeof body.projectId === "string" && body.projectId !== "" ? body.projectId : null;

    let orgId: string;
    if (typeof body.orgId === "string") {
      if (!ctx.orgIds.includes(body.orgId)) return reply.code(404).send({ error: "organisation not found" });
      orgId = body.orgId;
    } else if (projectId) {
      const rows = isUuid(projectId)
        ? await deps.dbh.db
            .select({ orgId: projects.orgId })
            .from(projects)
            .where(and(eq(projects.id, projectId), inArray(projects.orgId, ctx.orgIds)))
            .limit(1)
        : [];
      if (!rows[0]) return reply.code(404).send({ error: "project not found" });
      orgId = rows[0].orgId;
    } else {
      orgId = ctx.orgIds[0]!;
    }

    const role = await orgRole(deps, ctx, orgId);
    if (!isAdmin(role)) return reply.code(403).send({ error: ADMIN_ONLY });

    if (typeof body.area !== "string" || body.area.trim() === "") return reply.code(400).send({ error: "the area is required" });
    const area = body.area.trim();
    if (area.length > MAX_AREA) return reply.code(400).send({ error: `the area is longer than ${MAX_AREA} characters` });
    if (!isPlannerKind(body.kind)) return reply.code(400).send({ error: "kind must be idea, bug or query" });
    const defaultKind = body.kind;
    if (typeof body.csv !== "string") return reply.code(400).send({ error: "csv must be the file's text" });
    if (projectId && !(await projectInOrg(deps, orgId, projectId))) return reply.code(404).send({ error: "project not found" });

    const sheet = readSheet(parseCsv(body.csv), { defaultKind, today: todayUtc() });
    if (!sheet.ok) return reply.code(400).send({ error: sheet.error });
    const dataRows = sheet.rows.length + sheet.skipped.length;
    if (dataRows > MAX_IMPORT_ROWS) return reply.code(400).send({ error: `the file has more than ${MAX_IMPORT_ROWS} rows` });

    // Ids are made here so each row's comments can name their item without
    // relying on the order RETURNING hands rows back in.
    const now = new Date();
    const notes = [...sheet.notes];
    for (const r of sheet.rows) {
      if (r.title.length > MAX_TITLE) notes.push({ row: r.row, note: `title cut to ${MAX_TITLE} characters` });
    }
    notes.sort((a, b) => a.row - b.row);
    const items = sheet.rows.map((r) => ({ ...r, id: randomUUID() }));
    const itemValues = items.map((r) => ({
      id: r.id,
      orgId,
      projectId,
      area,
      title: r.title.slice(0, MAX_TITLE),
      kind: r.kind,
      priority: r.priority,
      status: r.status,
      reportedBy: r.reportedBy,
      reportedOn: r.reportedOn,
      sheetNumber: r.sheetNumber,
      createdAt: now,
      updatedAt: now,
    }));
    const commentValues = items.flatMap((r) =>
      r.comments.map((line, ordinal) => ({
        orgId,
        itemId: r.id,
        entry: "comment" as const,
        authorKind: "import" as const,
        authorName: IMPORT_AUTHOR,
        body: line,
        ordinal,
        createdAt: now,
      })),
    );
    await deps.dbh.db.transaction(async (tx) => {
      for (let i = 0; i < itemValues.length; i += INSERT_CHUNK) {
        await tx.insert(plannerItems).values(itemValues.slice(i, i + INSERT_CHUNK));
      }
      for (let i = 0; i < commentValues.length; i += INSERT_CHUNK) {
        await tx.insert(plannerComments).values(commentValues.slice(i, i + INSERT_CHUNK));
      }
      await tx.insert(auditLog).values({
        orgId,
        actorUserId: ctx.userId,
        action: "planner.import",
        target: `planner:${area}`,
        payload: { projectId, area, defaultKind, added: items.length, skipped: sheet.skipped.length, notes: notes.length },
      });
    });
    return { added: items.length, skipped: sheet.skipped, notes, summary: sheet.summary };
  });

  /** Edit any item of the organisation, whoever reported it (spec "Editing another member's item"). */
  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>("/api/planner/:id", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const existing = await loadItem(deps, ctx, req.params.id);
    if (!existing) return reply.code(404).send({ error: NOT_FOUND });
    const role: OrgRole | null = await orgRole(deps, ctx, existing.orgId);
    if (!canWrite(role)) return reply.code(403).send({ error: VIEWER_REFUSED });

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const bad = checkFields(body, false);
    if (bad) return reply.code(bad.code).send({ error: bad.error });

    const set: Partial<typeof plannerItems.$inferInsert> = {};
    if (typeof body.title === "string") set.title = body.title.trim();
    if (isPlannerKind(body.kind)) set.kind = body.kind;
    if (isPlannerPriority(body.priority)) set.priority = body.priority;
    if (body.area === null) set.area = "";
    else if (typeof body.area === "string") set.area = body.area.trim();
    if (body.projectId === null || body.projectId === "") set.projectId = null;
    else if (typeof body.projectId === "string") {
      if (!(await projectInOrg(deps, existing.orgId, body.projectId))) return reply.code(404).send({ error: "project not found" });
      set.projectId = body.projectId;
    }
    if (Object.keys(set).length > 0) {
      await deps.dbh.db
        .update(plannerItems)
        .set({ ...set, updatedAt: new Date() })
        .where(and(eq(plannerItems.id, existing.id), inArray(plannerItems.orgId, ctx.orgIds)));
    }
    const item = await loadItem(deps, ctx, existing.id);
    return { item };
  });

  /** Add a comment to the log (spec "Adding a comment", "Empty comment"). */
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>("/api/planner/:id/comments", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const item = await loadItem(deps, ctx, req.params.id);
    if (!item) return reply.code(404).send({ error: NOT_FOUND });
    if (!canWrite(await orgRole(deps, ctx, item.orgId))) return reply.code(403).send({ error: VIEWER_REFUSED });

    const raw = req.body && typeof req.body === "object" ? req.body.body : undefined;
    const text = typeof raw === "string" ? raw.trim() : "";
    if (text === "") return reply.code(400).send({ error: COMMENT_REQUIRED });
    if (text.length > MAX_COMMENT) return reply.code(400).send({ error: `the comment is longer than ${MAX_COMMENT} characters` });

    const inserted = await deps.dbh.db
      .insert(plannerComments)
      .values({
        orgId: item.orgId,
        itemId: item.id,
        entry: "comment",
        authorKind: "person",
        authorUserId: ctx.userId,
        authorName: await myName(deps, ctx),
        body: text,
      })
      .returning();
    const c = inserted[0]!;
    return reply.code(201).send({ comment: toCommentDto(c) });
  });

  /**
   * Status by hand, to any of the five statuses (spec "Closing by hand",
   * "Manual override"). The shared mover logs the change with the person; the
   * same status again is a no-op. This is the only route that sets Closed (D8).
   */
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>("/api/planner/:id/status", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const existing = await loadItem(deps, ctx, req.params.id);
    if (!existing) return reply.code(404).send({ error: NOT_FOUND });
    if (!canWrite(await orgRole(deps, ctx, existing.orgId))) return reply.code(403).send({ error: VIEWER_REFUSED });

    const to = req.body && typeof req.body === "object" ? req.body.status : undefined;
    if (!isPlannerStatus(to)) {
      return reply.code(400).send({ error: "status must be new, shaping, in_progress, needs_confirmation or closed" });
    }
    await movePlannerStatus(deps.dbh.db, existing, to, { kind: "person", userId: ctx.userId, name: await myName(deps, ctx) });
    const item = await loadItem(deps, ctx, existing.id);
    return { item };
  });

  /**
   * Delete, for admins and owners (spec "Admin deletes an item", "Member tries
   * to delete"). The comments cascade; a linked conversation keeps its
   * messages and only loses its pointer, and the issue on GitHub is not
   * touched. Irreversible, so it is audited as gate.ts and write.ts do.
   */
  app.delete<{ Params: { id: string } }>("/api/planner/:id", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const existing = await loadItem(deps, ctx, req.params.id);
    if (!existing) return reply.code(404).send({ error: NOT_FOUND });
    const role = await orgRole(deps, ctx, existing.orgId);
    if (!isAdmin(role)) return reply.code(403).send({ error: canWrite(role) ? ADMIN_ONLY : VIEWER_REFUSED });

    await deps.dbh.db.transaction(async (tx) => {
      await tx.delete(plannerItems).where(and(eq(plannerItems.id, existing.id), inArray(plannerItems.orgId, ctx.orgIds)));
      await tx.insert(auditLog).values({
        orgId: existing.orgId,
        actorUserId: ctx.userId,
        action: "planner.delete",
        target: existing.id,
        payload: { title: existing.title, conversationId: existing.conversation?.id ?? null, issueUrl: existing.issue?.url ?? null },
      });
    });
    return { ok: true };
  });
}
