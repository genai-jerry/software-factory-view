import { generateKeyPairSync } from "node:crypto";
import { CredentialStore, decryptSecret, encryptSecret, loadConfig } from "@console/core";
import {
  askOwners,
  auditLog,
  estates,
  issues,
  memberships,
  orchestratorSecrets,
  orgs,
  repos,
  sessions,
  telegramLinks,
  tokenWaits,
  userAgentTokens,
  users,
} from "@console/db";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppDeps } from "../src/context.js";
import { checkTokenShape, recordAskOwner, savePersonalToken } from "../src/personal-token.js";
import { useTelegramApi } from "../src/telegram/index.js";
import type { Keyboard, TelegramApi, TgMessage } from "../src/telegram/client.js";
import { resolveWorkOwner, waitingRole } from "../src/work-owner.js";

const MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
const PKCS8 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
const ORCH = "http://127.0.0.1:8080";
const DISPATCH = { authorization: "Bearer op-token" };
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/migrations");

class FakeTelegram implements TelegramApi {
  sent: Array<{ chatId: number; html: string }> = [];
  async sendMessage(chatId: number, html: string, _k?: Keyboard): Promise<TgMessage> {
    this.sent.push({ chatId, html });
    return { message_id: this.sent.length, chat: { id: chatId, type: "private" } };
  }
  async editMessage() {}
  async answerCallback() {}
  async typing() {}
  async setWebhook() {}
}

let pg: PGlite;
let app: Awaited<ReturnType<typeof buildApp>>;
let deps: AppDeps;
let tg: FakeTelegram;
const id: Record<string, string> = {};

async function migrate(db: PGlite, only?: string) {
  for (const file of (await readdir(MIGRATIONS)).filter((f) => f.endsWith(".sql") && (!only || f === only)).sort()) {
    for (const stmt of (await readFile(join(MIGRATIONS, file), "utf8")).split("--> statement-breakpoint")) {
      if (stmt.trim()) await db.exec(stmt.trim());
    }
  }
}

const as = (who: "alice" | "bob") => ({ cookie: `console_session=sess-${who}`, "x-console-csrf": "1" });

beforeEach(async () => {
  pg = new PGlite();
  await migrate(pg);
  const db = drizzle(pg);
  const cfg = loadConfig({
    CONSOLE_MASTER_KEY: MASTER_KEY,
    NODE_ENV: "test",
    ORCHESTRATOR_URL: ORCH,
    ORCHESTRATOR_DISPATCH_TOKEN: "op-token",
    TELEGRAM_BOT_TOKEN: "bot-token",
    TELEGRAM_BOT_USERNAME: "compass_bot",
    TELEGRAM_WEBHOOK_SECRET: "hook-secret",
    PUBLIC_ORIGIN: "https://compass.test",
  } as never);
  deps = {
    cfg,
    dbh: { db: db as never, sql: null as never, close: async () => undefined },
    credentials: new CredentialStore({
      masterKey: MASTER_KEY,
      apiUrl: "https://api.invalid",
      load: async () => null,
      env: { appId: "1", privateKeyPem: PKCS8, webhookSecret: "s", clientId: "c", clientSecret: "cs" },
    }),
    ingestQueue: { add: async () => undefined } as never,
    reconcileQueue: { add: async () => undefined } as never,
    openspecQueue: { add: async () => undefined } as never,
  };
  tg = new FakeTelegram();
  useTelegramApi(deps, tg);
  const d = deps.dbh.db;
  const alice = (await d.insert(users).values({ ghUserId: 11, login: "alice", name: "Alice Jones", encryptedOauthToken: encryptSecret("t", MASTER_KEY) }).returning())[0]!;
  const bob = (await d.insert(users).values({ ghUserId: 12, login: "bob", encryptedOauthToken: encryptSecret("t", MASTER_KEY) }).returning())[0]!;
  const org = (await d.insert(orgs).values({ name: "acme", orchestrator: "software-factory" }).returning())[0]!;
  await d.insert(memberships).values([
    { orgId: org.id, userId: alice.id, role: "owner" },
    { orgId: org.id, userId: bob.id, role: "member" },
  ]);
  await d.insert(sessions).values([
    { id: "sess-alice", userId: alice.id, expiresAt: new Date(Date.now() + 3600_000) },
    { id: "sess-bob", userId: bob.id, expiresAt: new Date(Date.now() + 3600_000) },
  ]);
  const estate = (await d.insert(estates).values({ orgId: org.id, name: "acme", installationId: 7 }).returning())[0]!;
  const coord = (await d.insert(repos).values({ orgId: org.id, estateId: estate.id, ghNodeId: "R1", fullName: "acme/coord" }).returning())[0]!;
  const api = (await d.insert(repos).values({ orgId: org.id, estateId: estate.id, ghNodeId: "R2", fullName: "acme/api" }).returning())[0]!;
  Object.assign(id, { org: org.id, alice: alice.id, bob: bob.id, coord: coord.id, api: api.id });

  const mk = async (repoId: string, number: number, title: string, more: Partial<typeof issues.$inferInsert> = {}) =>
    (
      await d
        .insert(issues)
        .values({ orgId: org.id, repoId, ghNodeId: `I-${repoId}-${number}`, number, title, state: "open", ghUpdatedAt: new Date(), ...more })
        .returning()
    )[0]!;
  // An epic Bob opened through Compass (GitHub shows Alice: the audit row wins).
  const epic = await mk(coord.id, 5, "Calls follow the clinic's hours", { kind: "epic", author: "alice" });
  await d.insert(auditLog).values({ orgId: org.id, actorUserId: bob.id, action: "work.add", target: "acme/coord#5", payload: {} });
  // Its task in the API repo, linked only by the body's cross-repo marker.
  await mk(api.id, 9, "task(5): Store the opening hours", { kind: "task", body: "Part of acme/coord#5", author: "factory-app[bot]" });
  // A test case linked by parent id.
  await mk(coord.id, 6, "test(5): ST-1 Calls stop at closing", { kind: "test", parentIssueId: epic.id, author: "factory-app[bot]" });
  // A bug found by the title alone.
  await mk(coord.id, 7, "bug(5): Calls ring after hours", { author: "factory-app[bot]" });
  // An issue the App opened itself, and one a person outside Compass opened.
  await mk(coord.id, 20, "Nightly drift report", { author: "factory-app[bot]" });
  await mk(coord.id, 21, "A stranger's idea", { author: "stranger" });
  // Fixes a role filed while running on the API task, in another repo and in the same one.
  await mk(coord.id, 23, "Fix the flaky clock test", { author: "factory-app[bot]", body: "Found by QA.\n\nFiled from acme/api#9\n" });
  await mk(api.id, 24, "Fix the lint rule", { author: "factory-app[bot]", body: "Found on the task (#9).\nFiled from #9" });
  // An issue Alice opened on GitHub directly.
  await mk(coord.id, 22, "Alice's own idea", { author: "Alice" });
  id.epic = epic.id;
  app = await buildApp(deps);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
});

const credential = (q: string) => app.inject({ method: "GET", url: `/api/orchestrator/credential?${q}`, headers: DISPATCH });

describe("Your subscription token", () => {
  it("checks the shape: a subscription token, not an API key or junk", () => {
    expect(checkTokenShape("  sk-ant-oat01-abcdefghijklmnop  ")).toEqual({ ok: true, token: "sk-ant-oat01-abcdefghijklmnop" });
    expect(checkTokenShape("sk-ant-api03-abcdefghijklmnop")).toMatchObject({ ok: false, error: expect.stringContaining("API key") });
    expect(checkTokenShape("hello")).toMatchObject({ ok: false });
    expect(checkTokenShape("sk-ant-oat01-abc def ghi jkl")).toMatchObject({ ok: false });
    expect(checkTokenShape(42)).toMatchObject({ ok: false });
  });

  it("saves it sealed, never shows it, and removes it", async () => {
    const before = await app.inject({ method: "GET", url: "/api/me/agent-token", headers: as("alice") });
    expect(before.json()).toEqual({ set: false, updatedAt: null, lastUsedAt: null });

    const noCsrf = await app.inject({ method: "POST", url: "/api/me/agent-token", headers: { cookie: "console_session=sess-alice" }, payload: { token: "sk-ant-oat01-secret-value-123" } });
    expect(noCsrf.statusCode).toBe(403);
    const bad = await app.inject({ method: "POST", url: "/api/me/agent-token", headers: as("alice"), payload: { token: "sk-ant-api03-nope-nope-nope" } });
    expect(bad.statusCode).toBe(400);

    const saved = await app.inject({ method: "POST", url: "/api/me/agent-token", headers: as("alice"), payload: { token: " sk-ant-oat01-secret-value-123 " } });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain("secret-value");
    expect(saved.json()).toMatchObject({ set: true, lastUsedAt: null });
    const row = (await deps.dbh.db.select().from(userAgentTokens).where(eq(userAgentTokens.userId, id.alice!)))[0]!;
    expect(row.encryptedToken).not.toContain("secret-value");
    expect(decryptSecret(row.encryptedToken, MASTER_KEY)).toBe("sk-ant-oat01-secret-value-123");

    const got = await app.inject({ method: "GET", url: "/api/me/agent-token", headers: as("alice") });
    expect(got.body).not.toContain("secret-value");
    expect(got.json()).toMatchObject({ set: true });
    // Bob sees his own, not Alice's.
    expect((await app.inject({ method: "GET", url: "/api/me/agent-token", headers: as("bob") })).json()).toMatchObject({ set: false });

    const gone = await app.inject({ method: "DELETE", url: "/api/me/agent-token", headers: as("alice") });
    expect(gone.json()).toMatchObject({ set: false });
    expect(await deps.dbh.db.select().from(userAgentTokens)).toEqual([]);
  });
});

describe("whose work it is", () => {
  const owner = async (repo: string, n: number) => {
    const got = await resolveWorkOwner(deps, repo, n, { live: null });
    return got.kind === "owner" ? got.owner.login : got.kind;
  };

  it("is the person who opened the epic in Compass, for the epic and everything under it, across repos", async () => {
    expect(await owner("acme/coord", 5)).toBe("bob");
    expect(await owner("acme/api", 9)).toBe("bob"); // Part of acme/coord#5
    expect(await owner("acme/coord", 6)).toBe("bob"); // parent id
    expect(await owner("acme/coord", 7)).toBe("bob"); // bug(5) in the title
  });

  it("follows an issue a factory role filed back to the work it was running on", async () => {
    expect(await owner("acme/coord", 23)).toBe("bob"); // Filed from acme/api#9 -> acme/coord#5
    expect(await owner("acme/api", 24)).toBe("bob"); // Filed from #9
  });

  it("is the GitHub author when they are in Compass, and nobody for the App or a stranger", async () => {
    expect(await owner("acme/coord", 22)).toBe("alice");
    expect(await owner("acme/coord", 20)).toBe("none");
    expect(await owner("acme/coord", 21)).toBe("none");
    expect(await owner("acme/nowhere", 1)).toBe("unknown-repo");
  });

  it("maps a live GitHub author by user id when the projection has not got the issue yet", async () => {
    const got = await resolveWorkOwner(deps, "acme/coord", 99, {
      live: async () => ({ issueId: null, title: "Fresh", body: null, author: "renamed-alice", authorId: 11, authorIsBot: false, parentIssueId: null }),
    });
    expect(got).toMatchObject({ kind: "owner", owner: { login: "alice" } });
  });
});

describe("GET /api/orchestrator/credential", () => {
  it("needs the dispatch token, a known repo and an issue", async () => {
    expect((await app.inject({ method: "GET", url: "/api/orchestrator/credential?repo=acme/coord&issue=5" })).statusCode).toBe(401);
    expect((await credential("repo=acme/nowhere&issue=5")).statusCode).toBe(404);
    expect((await credential("repo=acme/coord")).statusCode).toBe(400);
  });

  it("hands over the owner's token for the run, and says it was used", async () => {
    await savePersonalToken(deps, id.bob!, "sk-ant-oat01-bob");
    const res = await credential("repo=acme/api&issue=9");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toEqual({ env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-bob" }, user: { login: "bob", name: "bob" } });
    const row = (await deps.dbh.db.select().from(userAgentTokens).where(eq(userAgentTokens.userId, id.bob!)))[0]!;
    expect(row.lastUsedAt).not.toBeNull();
  });

  it("never falls back to the org's token", async () => {
    await deps.dbh.db.insert(orchestratorSecrets).values({ orgId: id.org!, name: "CLAUDE_CODE_OAUTH_TOKEN", encryptedValue: encryptSecret("sk-ant-oat01-org", MASTER_KEY), updatedBy: "alice" });
    const res = await credential("repo=acme/coord&issue=5");
    expect(res.statusCode).toBe(409);
    expect(res.body).not.toContain("sk-ant-oat01-org");
  });

  it("waits for the owner's token: one Decisions item, one Telegram message, a banner on the work", async () => {
    await deps.dbh.db.insert(telegramLinks).values({ userId: id.bob!, chatId: 555 });
    const first = await credential("repo=acme/api&issue=9");
    expect(first.statusCode).toBe(409);
    expect(first.json()).toEqual({ missing: "token", user: { login: "bob", name: "bob" }, message: "Waiting for bob to add their subscription token" });
    await credential("repo=acme/api&issue=9");
    await credential("repo=acme/coord&issue=6");
    const waits = await deps.dbh.db.select().from(tokenWaits);
    expect(waits.map((w) => [w.repo, w.issueNumber, w.userId, w.title, w.rootIssueId]).sort()).toEqual([
      ["acme/api", 9, id.bob, "Calls follow the clinic's hours", id.epic],
      ["acme/coord", 6, id.bob, "Calls follow the clinic's hours", id.epic],
    ]);
    // Told once per waiting run, by name.
    expect(tg.sent).toHaveLength(2);
    expect(tg.sent[0]!.chatId).toBe(555);
    expect(tg.sent[0]!.html).toContain("Calls follow the clinic's hours");
    expect(tg.sent[0]!.html).toContain("https://compass.test/token");
    expect(tg.sent[0]!.html).not.toMatch(/#\d/);

    const mine = (await app.inject({ method: "GET", url: "/api/me/token-waits", headers: as("bob") })).json();
    expect(mine.waits).toHaveLength(2);
    expect(mine.waits[0]).toMatchObject({ title: "Calls follow the clinic's hours", workId: id.epic });
    expect((await app.inject({ method: "GET", url: "/api/me/token-waits", headers: as("alice") })).json().waits).toEqual([]);

    const banner = (await app.inject({ method: "GET", url: `/api/epics/${id.epic}/token-wait`, headers: as("alice") })).json();
    expect(banner.waiting).toMatchObject({ message: "Waiting for bob to add their subscription token", you: false });
    const own = (await app.inject({ method: "GET", url: `/api/epics/${id.epic}/token-wait`, headers: as("bob") })).json();
    expect(own.waiting).toMatchObject({ you: true });
  });

  it("says when work has no owner in Compass, and records it without telling anyone", async () => {
    const res = await credential("repo=acme/coord&issue=20");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ missing: "owner", message: "This work has no owner in Compass" });
    const waits = await deps.dbh.db.select().from(tokenWaits);
    expect(waits).toHaveLength(1);
    expect(waits[0]!.userId).toBeNull();
    expect(tg.sent).toEqual([]);
  });

  it("clears the wait once the run gets its token", async () => {
    await credential("repo=acme/api&issue=9");
    expect(await deps.dbh.db.select().from(tokenWaits)).toHaveLength(1);
    await savePersonalToken(deps, id.bob!, "sk-ant-oat01-bob");
    expect((await credential("repo=acme/api&issue=9")).statusCode).toBe(200);
    expect(await deps.dbh.db.select().from(tokenWaits)).toEqual([]);
  });

  it("serves an ask the token of the person who started it", async () => {
    expect((await credential("ask=nobody-knows")).json()).toEqual({ missing: "owner", message: "This work has no owner in Compass" });
    await recordAskOwner(deps, "ask-1", id.alice!, id.org!);
    const waiting = await credential("ask=ask-1");
    expect(waiting.statusCode).toBe(409);
    expect(waiting.json()).toEqual({ missing: "token", user: { login: "alice", name: "Alice Jones" }, message: "Waiting for Alice Jones to add their subscription token" });
    await savePersonalToken(deps, id.alice!, "sk-ant-oat01-alice");
    expect((await credential("ask=ask-1")).json()).toEqual({ env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-alice" }, user: { login: "alice", name: "Alice Jones" } });
    expect(await deps.dbh.db.select().from(askOwners)).toHaveLength(1);
  });
});

describe("saving a token resumes the owner's waiting work", () => {
  it("clears the waits and dispatches the role the orchestrator held back", async () => {
    await credential("repo=acme/api&issue=9");
    const posted: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const u = String(url);
      posted.push({ url: u, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
      if (u.startsWith(`${ORCH}/runs?`)) {
        return Response.json([
          { id: "r1", repo: "acme/api", issue: 9, role: "builder", outcome: "needs-token", started_at: "2026-12-10T10:00:00Z" },
          { id: "r0", repo: "acme/api", issue: 9, role: "planner", outcome: "success", started_at: "2026-12-09T10:00:00Z" },
        ]);
      }
      if (u === `${ORCH}/dispatch`) return Response.json({ queued: true, dispatch_id: "d1" }, { status: 202 });
      return new Response("{}", { status: 404 });
    });
    const saved = await app.inject({ method: "POST", url: "/api/me/agent-token", headers: as("bob"), payload: { token: "sk-ant-oat01-bob-token" } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ set: true, resumed: 1 });
    expect(await deps.dbh.db.select().from(tokenWaits)).toEqual([]);
    const dispatch = posted.find((p) => p.url === `${ORCH}/dispatch`)!;
    expect(dispatch.body).toMatchObject({ owner: "acme", repo: "api", role: "builder", issue: 9 });
    expect(dispatch.body).not.toHaveProperty("claude_code_oauth_token");
  });

  it("only resumes a run the orchestrator held back for a token", () => {
    expect(waitingRole([{ role: "builder", outcome: "needs-token", started_at: "2" }, { role: "x", outcome: "ok", started_at: "1" }])).toBe("builder");
    expect(waitingRole([{ role: "builder", outcome: "success", started_at: "3" }, { role: "x", outcome: "needs-token", started_at: "1" }])).toBeNull();
    expect(waitingRole([])).toBeNull();
  });
});

describe("taking on work nobody owns", () => {
  const owner = async (repo: string, n: number) => {
    const got = await resolveWorkOwner(deps, repo, n, { live: null });
    return got.kind === "owner" ? got.owner.login : got.kind;
  };
  const idOf = async (n: number) => (await deps.dbh.db.select().from(issues).where(eq(issues.number, n)))[0]!.id;
  const claim = async (n: number, who: "alice" | "bob") => app.inject({ method: "POST", url: `/api/epics/${await idOf(n)}/own`, headers: as(who) });
  const audit = (userId: string, action: string, at: string, target = "acme/coord#20") =>
    deps.dbh.db.insert(auditLog).values({ orgId: id.org!, actorUserId: userId, action, target, at: new Date(at), payload: { via: "github" } });

  it("makes it mine and starts the run that waited", async () => {
    await savePersonalToken(deps, id.alice!, "sk-ant-oat01-alice");
    await credential("repo=acme/coord&issue=20");
    const dispatched: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).startsWith(`${ORCH}/runs?`)) return Response.json([{ id: "r1", role: "fasttrack", outcome: "needs-token", started_at: "2026-12-30T10:00:00Z" }]);
      if (String(url) === `${ORCH}/dispatch`) {
        dispatched.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json({ queued: true, dispatch_id: "d1" }, { status: 202 });
      }
      return new Response("{}", { status: 404 });
    });
    const res = await claim(20, "alice");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ resumed: 1, needsToken: false });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({ role: "fasttrack", issue: 20 });
    expect(await owner("acme/coord", 20)).toBe("alice");
    expect((await credential("repo=acme/coord&issue=20")).json().user.login).toBe("alice");
  });

  it("waits for my token when I have none", async () => {
    await credential("repo=acme/coord&issue=20");
    expect((await claim(20, "bob")).json()).toEqual({ resumed: 0, needsToken: true });
    const banner = await app.inject({ method: "GET", url: `/api/epics/${await idOf(20)}/token-wait`, headers: as("bob") });
    expect(banner.json().waiting).toMatchObject({ you: true, message: "Waiting for you to add your subscription token" });
  });

  it("never takes work from its owner, and a viewer cannot take any", async () => {
    const taken = await claim(5, "alice");
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toBe("bob already owns this work");
    await claim(20, "alice");
    expect((await claim(20, "bob")).statusCode).toBe(409);
    await deps.dbh.db.update(memberships).set({ role: "viewer" }).where(eq(memberships.userId, id.bob!));
    expect((await claim(21, "bob")).statusCode).toBe(403);
  });

  it("follows who assigned themselves on GitHub, until they come off it", async () => {
    await audit(id.alice!, "work.own", "2026-12-30T10:00:00Z");
    expect(await owner("acme/coord", 20)).toBe("alice");
    await audit(id.bob!, "work.own", "2026-12-30T11:00:00Z");
    expect(await owner("acme/coord", 20)).toBe("bob");
    await audit(id.bob!, "work.disown", "2026-12-30T12:00:00Z");
    expect(await owner("acme/coord", 20)).toBe("alice");
    await audit(id.alice!, "work.own", "2026-12-30T10:00:00Z", "acme/coord#5"); // Bob opened this one
    expect(await owner("acme/coord", 5)).toBe("bob");
  });
});

describe("migration of the org's token", () => {
  it("copies it to the person who stored it, when they have none, and leaves the org row", async () => {
    const d = deps.dbh.db;
    const sealed = encryptSecret("sk-ant-oat01-org-token", MASTER_KEY);
    await d.insert(orchestratorSecrets).values({ orgId: id.org!, name: "CLAUDE_CODE_OAUTH_TOKEN", encryptedValue: sealed, updatedBy: "Alice" });
    await d.insert(orchestratorSecrets).values({ orgId: id.org!, name: "ANTHROPIC_API_KEY", encryptedValue: encryptSecret("sk-ant-api-x", MASTER_KEY), updatedBy: "bob" });
    await migrate(pg, "0035_personal_tokens.sql");
    const rows = await d.select().from(userAgentTokens);
    expect(rows.map((r) => r.userId)).toEqual([id.alice]);
    expect(decryptSecret(rows[0]!.encryptedToken, MASTER_KEY)).toBe("sk-ant-oat01-org-token");
    expect(await d.select().from(orchestratorSecrets)).toHaveLength(2);

    // A person who already has their own keeps it.
    await savePersonalToken(deps, id.alice!, "sk-ant-oat01-alice-own");
    await migrate(pg, "0035_personal_tokens.sql");
    const after = (await d.select().from(userAgentTokens))[0]!;
    expect(decryptSecret(after.encryptedToken, MASTER_KEY)).toBe("sk-ant-oat01-alice-own");
  });
});
