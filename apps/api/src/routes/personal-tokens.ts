import { tokenWaits, users } from "@console/db";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { canWrite, orgRole, requireAuth, type AppDeps } from "../context.js";
import {
  askOwner,
  checkTokenShape,
  displayName,
  personalTokenFor,
  personalTokenMeta,
  removePersonalToken,
  savePersonalToken,
} from "../personal-token.js";
import { loadIssue } from "./read.js";
import { claimWork, clearWait, recordWait, resolveWorkOwner, resumeWaitsFor, waitMessage, waitsFor, type LiveIssueReader } from "../work-owner.js";

/**
 * Personal subscription tokens: each person's own token (Your token), the
 * orchestrator's credential fetch, and the work that waits for a token.
 */
export function registerPersonalTokenRoutes(app: FastifyInstance, deps: AppDeps, opts: { live?: LiveIssueReader | null } = {}): void {
  const db = deps.dbh.db;

  /** Whether I have a token, when I saved it and when a run last used it. Never the token. */
  app.get("/api/me/agent-token", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    return personalTokenMeta(deps, ctx.userId);
  });

  /** Save (or replace) my token. My waiting work then starts again, best-effort. */
  app.post<{ Body: { token?: unknown } }>("/api/me/agent-token", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    if (!deps.cfg.CONSOLE_MASTER_KEY) {
      return reply.code(409).send({ error: "Compass cannot store tokens yet: CONSOLE_MASTER_KEY is not set on this server." });
    }
    const checked = checkTokenShape(req.body?.token);
    if (!checked.ok) return reply.code(400).send({ error: checked.error });
    await savePersonalToken(deps, ctx.userId, checked.token);
    const resumed = await resumeWaitsFor(deps, ctx.userId, (msg) => req.log.warn(msg)).catch((err: unknown) => {
      req.log.warn({ err: (err as Error).message }, "could not resume waiting work");
      return 0;
    });
    return { ...(await personalTokenMeta(deps, ctx.userId)), resumed };
  });

  app.delete("/api/me/agent-token", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    await removePersonalToken(deps, ctx.userId);
    return personalTokenMeta(deps, ctx.userId);
  });

  /** My work that waits for my token: Decisions shows one card each. */
  app.get("/api/me/token-waits", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const rows = await waitsFor(deps, ctx.userId);
    return {
      waits: rows.map((w) => ({
        id: w.id,
        repo: w.repo,
        title: w.title,
        workId: w.rootIssueId ?? w.issueId,
        since: w.since.toISOString(),
      })),
    };
  });

  /** Whether a work item (or any of its tasks) waits for a token, for its page's banner. */
  app.get<{ Params: { id: string } }>("/api/epics/:id/token-wait", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const row = (
      await db
        .select({ userId: tokenWaits.userId, login: users.login, name: users.name })
        .from(tokenWaits)
        .leftJoin(users, eq(users.id, tokenWaits.userId))
        .where(
          and(
            inArray(tokenWaits.orgId, ctx.orgIds),
            or(eq(tokenWaits.rootIssueId, req.params.id), eq(tokenWaits.issueId, req.params.id)),
          ),
        )
        .orderBy(desc(tokenWaits.lastSeenAt))
        .limit(1)
    )[0];
    if (!row) return { waiting: null };
    const owner = row.userId && row.login ? { login: row.login, name: row.name } : null;
    return {
      waiting: {
        message: row.userId === ctx.userId ? "Waiting for you to add your subscription token" : waitMessage(owner),
        owner,
        you: row.userId === ctx.userId,
      },
    };
  });

  /** "Make it mine": take on work that has no owner, on my own subscription. */
  app.post<{ Params: { id: string } }>("/api/epics/:id/own", async (req, reply) => {
    const ctx = await requireAuth(deps, req, reply);
    if (!ctx) return;
    const found = await loadIssue(deps, ctx, req.params.id);
    if (!found) return reply.code(404).send({ error: "work not found" });
    const { issue, repo } = found;
    if (!canWrite(await orgRole(deps, ctx, repo.orgId))) return reply.code(403).send({ error: "viewers can read this work but not take it on" });
    if (issue.state !== "open") return reply.code(409).send({ error: "this work is closed" });
    const me = (await db.select({ id: users.id, login: users.login, name: users.name }).from(users).where(eq(users.id, ctx.userId)).limit(1))[0]!;
    const got = await claimWork(deps, me, repo.fullName, issue.number, (msg) => req.log.warn(msg));
    if (got.kind === "unknown-repo") return reply.code(404).send({ error: "unknown repository" });
    if (got.kind === "taken") return reply.code(409).send({ error: `${displayName(got.owner)} already owns this work` });
    return { resumed: got.resumed, needsToken: got.needsToken };
  });

  /** The orchestrator's credential: the dispatch token it was given, as on its other routes. */
  function orchestratorAuthorised(authorization: string | undefined): boolean {
    const expected = deps.cfg.ORCHESTRATOR_DISPATCH_TOKEN.trim();
    return Boolean(expected) && authorization === `Bearer ${expected}`;
  }

  /**
   * Whose token a run uses (personal-tokens contract). `repo&issue`: the
   * work's owner, resolved through its epic; `ask`: whoever started the ask.
   * 200 hands over the token for this one run; 409 says who it waits for, and
   * for an issue records the wait and tells the owner once.
   */
  app.get<{ Querystring: { repo?: string; issue?: string; ask?: string } }>("/api/orchestrator/credential", async (req, reply) => {
    if (!orchestratorAuthorised(req.headers.authorization)) return reply.code(401).send({ error: "dispatch token required" });
    reply.header("cache-control", "no-store");

    const askId = (req.query.ask ?? "").trim();
    if (askId) {
      const who = await askOwner(deps, askId);
      if (!who) return reply.code(409).send({ missing: "owner", message: waitMessage(null) });
      const user = { login: who.login, name: displayName(who) };
      const token = await personalTokenFor(deps, who.id, { markUsed: true });
      if (!token) return reply.code(409).send({ missing: "token", user, message: waitMessage(who) });
      return { env: { CLAUDE_CODE_OAUTH_TOKEN: token }, user };
    }

    const fullName = (req.query.repo ?? "").trim();
    const number = Number(req.query.issue);
    if (!fullName || !Number.isInteger(number) || number < 1) return reply.code(400).send({ error: "repo and issue, or ask, are required" });
    const got = await resolveWorkOwner(deps, fullName, number, { live: opts.live });
    if (got.kind === "unknown-repo") return reply.code(404).send({ error: "unknown repository" });
    const log = (msg: string) => req.log.warn(msg);
    if (got.kind === "none") {
      await recordWait(deps, got.issue, got.root, null, log);
      return reply.code(409).send({ missing: "owner", message: waitMessage(null) });
    }
    const user = { login: got.owner.login, name: displayName(got.owner) };
    const token = await personalTokenFor(deps, got.owner.id, { markUsed: true });
    if (!token) {
      await recordWait(deps, got.issue, got.root, got.owner, log);
      return reply.code(409).send({ missing: "token", user, message: waitMessage(got.owner) });
    }
    await clearWait(deps, got.issue.repo, got.issue.number);
    return { env: { CLAUDE_CODE_OAUTH_TOKEN: token }, user };
  });
}
