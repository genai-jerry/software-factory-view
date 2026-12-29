import { randomUUID } from "node:crypto";
import { decryptSecret, encryptSecret } from "@console/core";
import { askOwners, userAgentTokens, users } from "@console/db";
import { eq, lt } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import type { AppDeps } from "./context.js";
import { askOrchestrator, type AskAnswer, type AskBody, type OrchestratorProxyError } from "./orchestrator-dispatch.js";

/**
 * Personal subscription tokens. Every Compass user stores their own Claude
 * subscription token (`claude setup-token`); agent work runs only on the token
 * of the person who started it, never on an org-wide one. A token is sealed
 * with CONSOLE_MASTER_KEY and never sent back to a browser.
 */

/** The shape a `claude setup-token` value has: `sk-ant-oat…`, one line, sane length. */
export function checkTokenShape(raw: unknown): { ok: true; token: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "Paste the token that `claude setup-token` printed." };
  const token = raw.trim();
  if (!token) return { ok: false, error: "Paste the token that `claude setup-token` printed." };
  if (!token.startsWith("sk-ant-oat")) {
    return {
      ok: false,
      error: token.startsWith("sk-ant-api")
        ? "That is an API key. Compass needs your subscription token: run `claude setup-token` and paste what it prints."
        : "That does not look like a subscription token. It starts with sk-ant-oat: run `claude setup-token` and paste what it prints.",
    };
  }
  if (token.length < 20 || token.length > 512 || /\s/.test(token)) {
    return { ok: false, error: "That token looks cut off or has spaces in it. Copy it again from `claude setup-token`." };
  }
  return { ok: true, token };
}

/** Whether a person has a token, and when it was saved and last used. Never the token. */
export async function personalTokenMeta(
  deps: AppDeps,
  userId: string,
): Promise<{ set: boolean; updatedAt: string | null; lastUsedAt: string | null }> {
  const row = (await deps.dbh.db.select().from(userAgentTokens).where(eq(userAgentTokens.userId, userId)).limit(1))[0];
  return {
    set: Boolean(row),
    updatedAt: row?.updatedAt.toISOString() ?? null,
    lastUsedAt: row?.lastUsedAt?.toISOString() ?? null,
  };
}

/**
 * A person's token, decrypted, or null when they have none (or it was sealed
 * under another master key and cannot be read, which is the same to them:
 * they must add it again). `markUsed` stamps lastUsedAt.
 */
export async function personalTokenFor(deps: AppDeps, userId: string, opts: { markUsed?: boolean } = {}): Promise<string | null> {
  const key = deps.cfg.CONSOLE_MASTER_KEY;
  if (!key) return null;
  const row = (await deps.dbh.db.select().from(userAgentTokens).where(eq(userAgentTokens.userId, userId)).limit(1))[0];
  if (!row) return null;
  let token: string;
  try {
    token = decryptSecret(row.encryptedToken, key);
  } catch {
    return null;
  }
  if (opts.markUsed) {
    await deps.dbh.db.update(userAgentTokens).set({ lastUsedAt: new Date() }).where(eq(userAgentTokens.userId, userId));
  }
  return token;
}

export async function savePersonalToken(deps: AppDeps, userId: string, token: string): Promise<void> {
  const encryptedToken = encryptSecret(token, deps.cfg.CONSOLE_MASTER_KEY);
  const now = new Date();
  await deps.dbh.db
    .insert(userAgentTokens)
    .values({ userId, encryptedToken, updatedAt: now, lastUsedAt: null })
    .onConflictDoUpdate({ target: userAgentTokens.userId, set: { encryptedToken, updatedAt: now, lastUsedAt: null } });
}

export async function removePersonalToken(deps: AppDeps, userId: string): Promise<void> {
  await deps.dbh.db.delete(userAgentTokens).where(eq(userAgentTokens.userId, userId));
}

/** The words shown when an action needs the person's own token and they have none. */
export const NEEDS_TOKEN =
  "Add your subscription token first. Compass runs Claude only on the token of the person asking: open Your token, run `claude setup-token`, and paste what it prints.";

/** Refuse an action for want of the caller's token: 409 with `needsToken`, which the page links to Your token. */
export function refuseNoToken(reply: FastifyReply): FastifyReply {
  return reply.code(409).send({ error: NEEDS_TOKEN, needsToken: true });
}

/**
 * Record who started a background ask before it is handed to the orchestrator,
 * so GET /api/orchestrator/credential?ask= serves that person's token.
 */
export async function recordAskOwner(deps: AppDeps, askId: string, userId: string, orgId: string | null): Promise<void> {
  await deps.dbh.db.insert(askOwners).values({ askId, userId, orgId }).onConflictDoNothing();
  // Asks finish in minutes; a week of rows is plenty to answer a late fetch.
  if (Math.random() < 0.02) {
    await deps.dbh.db
      .delete(askOwners)
      .where(lt(askOwners.createdAt, new Date(Date.now() - 7 * 86_400_000)))
      .catch(() => undefined);
  }
}

/** The person who started an ask, or null when Compass never recorded it. */
export async function askOwner(deps: AppDeps, askId: string): Promise<{ id: string; login: string; name: string | null } | null> {
  const row = (
    await deps.dbh.db
      .select({ id: users.id, login: users.login, name: users.name })
      .from(askOwners)
      .innerJoin(users, eq(users.id, askOwners.userId))
      .where(eq(askOwners.askId, askId))
      .limit(1)
  )[0];
  return row ?? null;
}

/** A person as the orchestrator and the pages name them. */
export function displayName(u: { login: string; name: string | null }): string {
  return u.name?.trim() || u.login;
}

/**
 * A question for the orchestrator's Claude session, attributed to the person
 * asking: the ask id is recorded against them first, so the orchestrator runs
 * it on their token (GET /api/orchestrator/credential?ask=). Their token also
 * rides in the body for an orchestrator that predates the credential fetch.
 */
export async function askAs(
  deps: AppDeps,
  asker: { userId: string; orgId: string | null; token: string },
  body: Omit<AskBody, "anthropicApiKey" | "claudeCodeOauthToken">,
  opts: { onQueued?: (queued: boolean) => void } = {},
): Promise<AskAnswer | OrchestratorProxyError> {
  const id = randomUUID();
  await recordAskOwner(deps, id, asker.userId, asker.orgId);
  return askOrchestrator(deps.cfg, { ...body, claudeCodeOauthToken: asker.token }, { ...opts, id });
}
