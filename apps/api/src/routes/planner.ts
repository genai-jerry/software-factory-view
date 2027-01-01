import { randomUUID } from "node:crypto";
import {
  PLANNER_KINDS,
  PLANNER_PRIORITIES,
  auditLog,
  movePlannerStatus,
  isPlannerKind,
  isPlannerPriority,
  isPlannerStatus,
  plannerComments,
  plannerItemProjects,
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
import { and, asc, count, desc, eq, exists, gte, ilike, inArray, lte, ne, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import { canWrite, isAdmin, orgRole, requireAuth, type AppDeps, type OrgRole, type RequestCtx } from "../context.js";
import { inNoProject, inProjects, plannerScope, type PlannerScope } from "../planner-access.js";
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
 * Every query is scoped with a WHERE clause to the items the caller may see:
 * those of their projects, and everything in an organisation they administer
 * (planner-access.ts). Any other item answers 404, never 403, so its existence
 * is not revealed. Viewers read; owners, admins and members write (design D3).
 */

/** The `project` filter's value for items in no project. */
export const NO_PROJECT = "none";
const PROJECT_REQUIRED = "pick at least one project";
const PROJECT_NOT_FOUND = "project not found";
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

/** Design D1: a page of the list holds 50 rows. */
export const PLANNER_PAGE_SIZE = 50;
const MAX_FILTER_VALUE = 200;

export interface PlannerItemDto {
  id: string;
  orgId: string;
  /** The item's projects the caller may see, by name; empty while nobody has placed it. */
  projects: Array<{ id: string; name: string }>;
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

/** One row of the grid: the item plus what its Comments cell shows (design "API contract", D6). */
export interface PlannerRowDto extends PlannerItemDto {
  /** `comment` entries only — status lines are history, not comments (D6). */
  commentLines: number;
  latestComment: { body: string; author: string; authorKind: "person" | "import" | "work"; createdAt: string } | null;
}

/** The answer of `GET /api/planner`: one page of rows, the total, and the tabs' counts. */
export interface PlannerListPage {
  orgs: Array<{ id: string; role: string }>;
  /** The projects the caller may see in the planner. */
  projects: PlannerScope["projects"];
  /** Open items in no project, for an admin to place; null for everyone else. */
  noProject: number | null;
  rows: PlannerRowDto[];
  total: number;
  page: number;
  pageSize: number;
  areas: Array<{ area: string; count: number }>;
  reporters: string[];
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
async function loadItems(
  deps: AppDeps,
  ctx: RequestCtx,
  scope: PlannerScope,
  where: SQL | undefined,
  window?: { limit: number; offset: number },
): Promise<PlannerItemDto[]> {
  const db = deps.dbh.db;
  const query = db
    .select({
      item: plannerItems,
      convId: shapeConversations.id,
      convKind: shapeConversations.kind,
      convTitle: shapeConversations.title,
      convUserId: shapeConversations.userId,
      starterLogin: starter.login,
      starterName: starter.name,
      issueRepo: repos.fullName,
    })
    .from(plannerItems)
    .leftJoin(shapeConversations, eq(shapeConversations.id, plannerItems.conversationId))
    .leftJoin(starter, eq(starter.id, plannerItems.conversationUserId))
    .leftJoin(repos, eq(repos.id, plannerItems.issueRepoId))
    .where(where)
    // Newest reported, then newest created, then id: a stable order, so two
    // loads never swap rows between pages (design "API contract").
    .orderBy(desc(plannerItems.reportedOn), desc(plannerItems.createdAt), desc(plannerItems.id))
    .$dynamic();
  const rows = await (window ? query.limit(window.limit).offset(window.offset) : query);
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
  // Only the projects the caller may see are named; `scope.projects` is in name order.
  const links = await db
    .select()
    .from(plannerItemProjects)
    .where(
      inArray(
        plannerItemProjects.itemId,
        rows.map((r) => r.item.id),
      ),
    );
  const linked = new Set(links.map((l) => `${l.itemId} ${l.projectId}`));
  return rows.map((r) => {
    const it = r.item;
    return {
      id: it.id,
      orgId: it.orgId,
      projects: scope.projects.filter((p) => linked.has(`${it.id} ${p.id}`)).map((p) => ({ id: p.id, name: p.name })),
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
  const scope = await plannerScope(deps, ctx);
  const found = await loadItems(deps, ctx, scope, and(eq(plannerItems.id, id), scope.where));
  return found[0] ?? null;
}

/**
 * The Comments cell of each row (D6): how many `comment` entries an item has
 * and the newest one. One query for the whole page, newest first, so the
 * first entry seen per item is its latest.
 */
async function withLatestComments(deps: AppDeps, ctx: RequestCtx, items: PlannerItemDto[]): Promise<PlannerRowDto[]> {
  if (items.length === 0) return [];
  const log = await deps.dbh.db
    .select({
      itemId: plannerComments.itemId,
      body: plannerComments.body,
      author: plannerComments.authorName,
      authorKind: plannerComments.authorKind,
      createdAt: plannerComments.createdAt,
    })
    .from(plannerComments)
    .where(
      and(
        inArray(plannerComments.orgId, ctx.orgIds),
        inArray(
          plannerComments.itemId,
          items.map((i) => i.id),
        ),
        eq(plannerComments.entry, "comment"),
      ),
    )
    .orderBy(desc(plannerComments.createdAt), desc(plannerComments.ordinal));
  const latest = new Map<string, PlannerRowDto["latestComment"]>();
  const lines = new Map<string, number>();
  for (const c of log) {
    lines.set(c.itemId, (lines.get(c.itemId) ?? 0) + 1);
    if (!latest.has(c.itemId)) {
      latest.set(c.itemId, { body: c.body, author: c.author, authorKind: c.authorKind, createdAt: c.createdAt.toISOString() });
    }
  }
  return items.map((it) => ({ ...it, commentLines: lines.get(it.id) ?? 0, latestComment: latest.get(it.id) ?? null }));
}

/** A query value as a list: a repeated key arrives as an array (design "API contract"). */
export function toList(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  return [];
}

/** The last value of a single-valued parameter, or undefined when absent. */
function single(v: unknown): string | undefined {
  const list = toList(v);
  return list.length === 0 ? undefined : list[list.length - 1];
}

/** A real calendar date written `YYYY-MM-DD`. */
function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export interface PlannerListFilters {
  page: number;
  /** A project id, or "none" for items in no project. Absent = every project the caller sees. */
  project: string | undefined;
  /** Absent = all areas; "" = No area (D2). */
  area: string | undefined;
  /** Empty = every status but Closed. */
  statuses: PlannerStatus[];
  kinds: PlannerKind[];
  priorities: PlannerPriority[];
  reporters: string[];
  from: string | undefined;
  to: string | undefined;
  /** Text search, trimmed; undefined when blank (design Task 2). */
  q: string | undefined;
}

/**
 * Hand validation of the list's query (profile convention: no zod for
 * requests). Every refusal names the parameter. Unknown parameters, the old
 * `sort` among them, are ignored.
 */
export function readListQuery(query: Record<string, unknown>): { ok: true; filters: PlannerListFilters } | { ok: false; error: string } {
  const pageRaw = single(query.page);
  let page = 1;
  if (pageRaw !== undefined) {
    if (!/^\d+$/.test(pageRaw) || Number(pageRaw) < 1 || !Number.isSafeInteger(Number(pageRaw))) {
      return { ok: false, error: "page must be a whole number from 1" };
    }
    page = Number(pageRaw);
  }
  const project = single(query.project);
  if (project !== undefined && project !== NO_PROJECT && !isUuid(project)) return { ok: false, error: "project must be a project id or none" };
  const area = single(query.area);
  if (area !== undefined && area.length > MAX_FILTER_VALUE) return { ok: false, error: `area is longer than ${MAX_FILTER_VALUE} characters` };
  const statuses = toList(query.status);
  if (!statuses.every(isPlannerStatus)) return { ok: false, error: "status must be new, shaping, in_progress, needs_confirmation or closed" };
  const kinds = toList(query.kind);
  if (!kinds.every(isPlannerKind)) return { ok: false, error: "kind must be idea, bug or query" };
  const priorities = toList(query.priority);
  if (!priorities.every(isPlannerPriority)) return { ok: false, error: "priority must be urgent, high, medium or low" };
  const reporters = toList(query.by);
  if (reporters.some((r) => r.length > MAX_FILTER_VALUE)) return { ok: false, error: `by is longer than ${MAX_FILTER_VALUE} characters` };
  const from = single(query.from);
  if (from !== undefined && !isIsoDate(from)) return { ok: false, error: "from must be a date written YYYY-MM-DD" };
  const to = single(query.to);
  if (to !== undefined && !isIsoDate(to)) return { ok: false, error: "to must be a date written YYYY-MM-DD" };
  if (from !== undefined && to !== undefined && from > to) return { ok: false, error: "from must be on or before to" };
  // A blank term is no term; the limit is counted on the trimmed term.
  const qRaw = single(query.q)?.trim();
  const q = qRaw === undefined || qRaw === "" ? undefined : qRaw;
  if (q !== undefined && q.length > MAX_FILTER_VALUE) return { ok: false, error: `the search is longer than ${MAX_FILTER_VALUE} characters` };
  return {
    ok: true,
    filters: {
      page,
      project,
      area,
      statuses: [...new Set(statuses)] as PlannerStatus[],
      kinds: [...new Set(kinds)] as PlannerKind[],
      priorities: [...new Set(priorities)] as PlannerPriority[],
      reporters: [...new Set(reporters)],
      from,
      to,
      q,
    },
  };
}

/** A LIKE pattern that finds `term` literally: `\`, `%` and `_` are escaped (Postgres's default escape is `\`). */
export function containsPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Every condition but the area one (D3: a tab's count follows every other filter). */
function filterConditions(db: Db, scope: SQL, f: PlannerListFilters): SQL[] {
  const conds: SQL[] = [scope];
  if (f.statuses.length === 0) conds.push(ne(plannerItems.status, "closed"));
  else conds.push(inArray(plannerItems.status, f.statuses));
  if (f.kinds.length > 0) conds.push(inArray(plannerItems.kind, f.kinds));
  if (f.priorities.length > 0) conds.push(inArray(plannerItems.priority, f.priorities));
  if (f.reporters.length > 0) conds.push(inArray(plannerItems.reportedBy, f.reporters));
  // `reported_on` is a date column in string mode, so ISO strings compare as dates.
  if (f.from !== undefined) conds.push(gte(plannerItems.reportedOn, f.from));
  if (f.to !== undefined) conds.push(lte(plannerItems.reportedOn, f.to));
  if (f.q !== undefined) {
    // Text search (spec "Text search"): the title or any comment contains the
    // term, ignoring case. Status lines are history, not comments (D6), so
    // they are not searched. The comment must sit in the item's own org.
    const pattern = containsPattern(f.q);
    const inComments = db
      .select({ one: plannerComments.id })
      .from(plannerComments)
      .where(
        and(
          eq(plannerComments.itemId, plannerItems.id),
          eq(plannerComments.orgId, plannerItems.orgId),
          eq(plannerComments.entry, "comment"),
          ilike(plannerComments.body, pattern),
        ),
      );
    conds.push(or(ilike(plannerItems.title, pattern), exists(inComments))!);
  }
  return conds;
}

/** Areas by name, "No area" last. */
function byAreaName(a: string, b: string): number {
  return a === "" ? (b === "" ? 0 : 1) : b === "" ? -1 : a.localeCompare(b);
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

/**
 * The number a new row takes (design D4): the highest whole number already used
 * as a sheet number in the same organisation and area, plus one, or "1" when
 * there is none. The sheet numbers each tab on its own, and so does the grid.
 * Numbers that are not whole numbers (an imported "12a") are skipped.
 */
export async function nextSheetNumber(db: Db, orgId: string, area: string): Promise<string> {
  const used = await db
    .selectDistinct({ n: plannerItems.sheetNumber })
    .from(plannerItems)
    .where(and(eq(plannerItems.orgId, orgId), eq(plannerItems.area, area)));
  let max = 0;
  for (const { n } of used) {
    const t = n?.trim() ?? "";
    if (!/^\d+$/.test(t)) continue;
    const v = Number(t);
    if (Number.isSafeInteger(v) && v > max) max = v;
  }
  return String(max + 1);
}

/**
 * The projects a write names, checked: at least one, all ones the caller may
 * see and write in, all of one organisation. Anything else reads as not found.
 */
function readProjects(raw: unknown, scope: PlannerScope, orgId?: string): { ok: true; ids: string[]; orgId: string } | { ok: false; code: number; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, code: 400, error: PROJECT_REQUIRED };
  const ids = [...new Set(raw)];
  const found = ids.map((id) => scope.projects.find((p) => p.id === id));
  const home = orgId ?? found[0]?.orgId;
  if (!home || found.some((p) => !p || p.orgId !== home)) return { ok: false, code: 404, error: PROJECT_NOT_FOUND };
  if (found.some((p) => !p!.canWrite)) return { ok: false, code: 403, error: VIEWER_REFUSED };
  return { ok: true, ids: ids as string[], orgId: home };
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
  return null;
}

export function registerPlannerRoutes(app: FastifyInstance, deps: AppDeps): void {
  /**
   * The list (openspec 252-planner-spreadsheet-grid, design D1-D3): one page
   * of 50 flat rows, newest reported first, with the total, the area tabs'
   * counts and the reporters for the header filter. Sorting, filtering and
   * paging run in the database, inside the caller's organisations; a filter
   * only narrows inside that scope.
   */
  app.get<{ Querystring: Record<string, unknown> }>("/api/planner", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const query = req.query && typeof req.query === "object" ? req.query : {};
    const read = readListQuery(query);
    if (!read.ok) return reply.code(400).send({ error: read.error });
    const f = read.filters;
    let orgIds = ctx.orgIds;
    const askedOrg = single(query.orgId);
    if (askedOrg !== undefined) {
      if (!ctx.orgIds.includes(askedOrg)) return reply.code(404).send({ error: "organisation not found" });
      orgIds = [askedOrg];
    }

    const db = deps.dbh.db;
    const scope = await plannerScope(deps, ctx, orgIds);
    if (f.project !== undefined && f.project !== NO_PROJECT && !scope.projects.some((p) => p.id === f.project)) {
      return reply.code(404).send({ error: PROJECT_NOT_FOUND });
    }
    // The scope, narrowed to the picked project: the areas and the reporters follow it too.
    const within =
      f.project === undefined ? scope.where : and(scope.where, f.project === NO_PROJECT ? inNoProject(deps) : inProjects(deps, [f.project]))!;
    const others = filterConditions(db, within, f);
    const conds = f.area === undefined ? others : [...others, eq(plannerItems.area, f.area)];
    const where = and(...conds);

    const totalRow = await db.select({ n: count() }).from(plannerItems).where(where);
    const total = Number(totalRow[0]?.n ?? 0);
    const items = await loadItems(deps, ctx, scope, where, {
      limit: PLANNER_PAGE_SIZE,
      offset: (f.page - 1) * PLANNER_PAGE_SIZE,
    });
    const rows = await withLatestComments(deps, ctx, items);

    // Every area in scope is a tab, even one a filter empties (design "API contract").
    const used = await db.selectDistinct({ area: plannerItems.area }).from(plannerItems).where(within);
    const counted = await db
      .select({ area: plannerItems.area, n: count() })
      .from(plannerItems)
      .where(and(...others))
      .groupBy(plannerItems.area);
    const countOf = new Map(counted.map((c) => [c.area, Number(c.n)]));
    const areas = used
      .map((u) => u.area)
      .sort(byAreaName)
      .map((area) => ({ area, count: countOf.get(area) ?? 0 }));
    const reporters = (await db.selectDistinct({ by: plannerItems.reportedBy }).from(plannerItems).where(within))
      .map((r) => r.by)
      .sort((a, b) => a.localeCompare(b));

    // What an admin still has to place; nobody else sees these items or their number.
    const loose =
      scope.adminOrgIds.length === 0
        ? null
        : Number(
            (
              await db
                .select({ n: count() })
                .from(plannerItems)
                .where(and(inArray(plannerItems.orgId, scope.adminOrgIds), ne(plannerItems.status, "closed"), inNoProject(deps)))
            )[0]?.n ?? 0,
          );
    const answer: PlannerListPage = {
      orgs: scope.orgs,
      projects: scope.projects,
      noProject: loose,
      rows,
      total,
      page: f.page,
      pageSize: PLANNER_PAGE_SIZE,
      areas,
      reporters,
    };
    return answer;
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

  /** Add: status New, reported by the signed-in person, today's date and the next number in its area (spec "Adding a bug", design D4). */
  app.post<{ Body: Record<string, unknown> }>("/api/planner", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const bad = checkFields(body, true);
    if (bad) return reply.code(bad.code).send({ error: bad.error });
    const into = readProjects(body.projectIds, await plannerScope(deps, ctx));
    if (!into.ok) return reply.code(into.code).send({ error: into.error });
    const orgId = into.orgId;

    const area = typeof body.area === "string" ? body.area.trim() : "";
    const sheetNumber = await nextSheetNumber(deps.dbh.db, orgId, area);
    const reportedBy = await myName(deps, ctx);
    const itemId = await deps.dbh.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(plannerItems)
        .values({
          orgId,
          area,
          sheetNumber,
          title: (body.title as string).trim(),
          kind: body.kind as PlannerKind,
          priority: isPlannerPriority(body.priority) ? body.priority : "medium",
          status: "new",
          reportedBy,
          reportedByUserId: ctx.userId,
          reportedOn: todayUtc(),
        })
        .returning({ id: plannerItems.id });
      const made = inserted[0]!.id;
      await tx.insert(plannerItemProjects).values(into.ids.map((projectId) => ({ itemId: made, projectId })));
      return made;
    });
    const item = await loadItem(deps, ctx, itemId);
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
    const scope = await plannerScope(deps, ctx);
    if (scope.adminOrgIds.length === 0) return reply.code(403).send({ error: ADMIN_ONLY });
    const into = readProjects(body.projectIds, scope);
    if (!into.ok) return reply.code(into.code).send({ error: into.error });
    const orgId = into.orgId;
    if (!scope.adminOrgIds.includes(orgId)) return reply.code(403).send({ error: ADMIN_ONLY });

    if (typeof body.area !== "string" || body.area.trim() === "") return reply.code(400).send({ error: "the area is required" });
    const area = body.area.trim();
    if (area.length > MAX_AREA) return reply.code(400).send({ error: `the area is longer than ${MAX_AREA} characters` });
    if (!isPlannerKind(body.kind)) return reply.code(400).send({ error: "kind must be idea, bug or query" });
    const defaultKind = body.kind;
    if (typeof body.csv !== "string") return reply.code(400).send({ error: "csv must be the file's text" });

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
      const links = itemValues.flatMap((it) => into.ids.map((projectId) => ({ itemId: it.id, projectId })));
      for (let i = 0; i < links.length; i += INSERT_CHUNK) {
        await tx.insert(plannerItemProjects).values(links.slice(i, i + INSERT_CHUNK));
      }
      for (let i = 0; i < commentValues.length; i += INSERT_CHUNK) {
        await tx.insert(plannerComments).values(commentValues.slice(i, i + INSERT_CHUNK));
      }
      await tx.insert(auditLog).values({
        orgId,
        actorUserId: ctx.userId,
        action: "planner.import",
        target: `planner:${area}`,
        payload: { projectIds: into.ids, area, defaultKind, added: items.length, skipped: sheet.skipped.length, notes: notes.length },
      });
    });
    return { added: items.length, skipped: sheet.skipped, notes, summary: sheet.summary };
  });

  /**
   * Put the items that are in no project into one, for admins and owners: every
   * one the list shows under "No project" with the same filters in the query.
   */
  app.post<{ Querystring: Record<string, unknown>; Body: Record<string, unknown> }>("/api/planner/assign", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const read = readListQuery(req.query && typeof req.query === "object" ? req.query : {});
    if (!read.ok) return reply.code(400).send({ error: read.error });
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const scope = await plannerScope(deps, ctx);
    if (scope.adminOrgIds.length === 0) return reply.code(403).send({ error: ADMIN_ONLY });
    const into = readProjects(body.projectIds, scope);
    if (!into.ok) return reply.code(into.code).send({ error: into.error });
    if (!scope.adminOrgIds.includes(into.orgId)) return reply.code(403).send({ error: ADMIN_ONLY });
    const db = deps.dbh.db;
    const f = read.filters;
    const conds = filterConditions(db, and(eq(plannerItems.orgId, into.orgId), inNoProject(deps))!, f);
    if (f.area !== undefined) conds.push(eq(plannerItems.area, f.area));
    const assigned = await db.transaction(async (tx) => {
      const found = await tx.select({ id: plannerItems.id }).from(plannerItems).where(and(...conds));
      const links = found.flatMap((it) => into.ids.map((projectId) => ({ itemId: it.id, projectId })));
      for (let i = 0; i < links.length; i += INSERT_CHUNK) {
        await tx.insert(plannerItemProjects).values(links.slice(i, i + INSERT_CHUNK)).onConflictDoNothing();
      }
      await tx.insert(auditLog).values({
        orgId: into.orgId,
        actorUserId: ctx.userId,
        action: "planner.assign",
        target: "planner",
        payload: { projectIds: into.ids, items: found.length },
      });
      return found.length;
    });
    return { assigned };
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
    let place: { ids: string[]; seen: string[] } | null = null;
    if (body.projectIds !== undefined) {
      const scope = await plannerScope(deps, ctx);
      const into = readProjects(body.projectIds, scope, existing.orgId);
      if (!into.ok) return reply.code(into.code).send({ error: into.error });
      place = { ids: into.ids, seen: scope.projects.map((p) => p.id) };
    }
    if (Object.keys(set).length > 0 || place) {
      await deps.dbh.db.transaction(async (tx) => {
        await tx
          .update(plannerItems)
          .set({ ...set, updatedAt: new Date() })
          .where(and(eq(plannerItems.id, existing.id), inArray(plannerItems.orgId, ctx.orgIds)));
        if (!place) return;
        // A project the person cannot see stays on the item: they were not shown it.
        await tx
          .delete(plannerItemProjects)
          .where(and(eq(plannerItemProjects.itemId, existing.id), inArray(plannerItemProjects.projectId, place.seen)));
        await tx.insert(plannerItemProjects).values(place.ids.map((projectId) => ({ itemId: existing.id, projectId }))).onConflictDoNothing();
      });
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
