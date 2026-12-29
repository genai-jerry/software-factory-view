import { randomBytes } from "node:crypto";
import { CredentialStore, encryptSecret, loadConfig } from "@console/core";
import { artifactCache, auditLog, changeArtifacts, changes, estates, issues, memberships, orgs, plannerComments, plannerItems, projects, repos, sessions, users } from "@console/db";
import { eq, sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppDeps } from "../src/context.js";
import { savePersonalToken } from "../src/personal-token.js";
import { askOwners, userAgentTokens } from "@console/db";
import { NAME_IT, liftTitle, pendingAnswers, settlePendingAnswers, settleStale, splitMocks, startAnswerCollector } from "../src/routes/shape.js";
import { ASK_GONE, askOrchestrator } from "../src/orchestrator-dispatch.js";
import { shapeConversations, shapeMessages } from "@console/db";

/**
 * Shape: a conversation about an idea, grounded in a repo through the
 * orchestrator's read-only session, with images for its Read tool; the
 * ```html mocks it answers with are shown apart from the prose; the
 * conversation becomes a requirement and then an issue with
 * `factory:intake`, the same door Add work uses. Private to its author.
 */

const MASTER_KEY = randomBytes(32).toString("base64");
let deps: AppDeps;
let app: Awaited<ReturnType<typeof buildApp>>;
const jerryCookie = "console_session=sess-jerry";
const otherCookie = "console_session=sess-other";
const viewerCookie = "console_session=sess-viewer";
const outsiderCookie = "console_session=sess-outsider";
const headers = (cookie: string) => ({ cookie, "x-console-csrf": "1", "content-type": "application/json" });
const id: Record<string, string> = {};
const PNG_B64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString("base64");
const ORCH = "https://orch.invalid";

beforeAll(async () => {
  const pg = new PGlite();
  const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/migrations");
  for (const file of (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort()) {
    for (const stmt of (await readFile(join(migrationsDir, file), "utf8")).split("--> statement-breakpoint")) {
      if (stmt.trim()) await pg.exec(stmt.trim());
    }
  }
  const db = drizzle(pg) as never;
  const cfg = loadConfig({
    CONSOLE_MASTER_KEY: MASTER_KEY,
    GITHUB_APP_WEBHOOK_SECRET: "s",
    NODE_ENV: "test",
    GITHUB_API_URL: "https://gh.invalid",
    ORCHESTRATOR_URL: ORCH,
    ORCHESTRATOR_DISPATCH_TOKEN: "dispatch-token",
    PUBLIC_ORIGIN: "https://sf.example.com",
  } as never);
  deps = {
    cfg,
    dbh: { db, sql: null as never, close: async () => undefined },
    credentials: new CredentialStore({
      masterKey: MASTER_KEY,
      apiUrl: "https://api.invalid",
      load: async () => null,
      env: { appId: "1", privateKeyPem: "x", webhookSecret: "s", clientId: "c", clientSecret: "cs" },
    }),
    ingestQueue: { add: async () => undefined } as never,
    reconcileQueue: { add: async () => undefined } as never,
    openspecQueue: { add: async () => undefined } as never,
  };
  app = await buildApp(deps);

  const d = deps.dbh.db;
  const jerry = (await d.insert(users).values({ ghUserId: 1, login: "jerry", encryptedOauthToken: encryptSecret("user-token", MASTER_KEY) }).returning())[0]!;
  const other = (await d.insert(users).values({ ghUserId: 2, login: "other", encryptedOauthToken: encryptSecret("other-token", MASTER_KEY) }).returning())[0]!;
  const viewer = (await d.insert(users).values({ ghUserId: 3, login: "viewer", encryptedOauthToken: encryptSecret("viewer-token", MASTER_KEY) }).returning())[0]!;
  const outsider = (await d.insert(users).values({ ghUserId: 4, login: "outsider", encryptedOauthToken: encryptSecret("outsider-token", MASTER_KEY) }).returning())[0]!;
  const org = (await d.insert(orgs).values({ name: "acme" }).returning())[0]!;
  const elsewhere = (await d.insert(orgs).values({ name: "elsewhere" }).returning())[0]!;
  await d.insert(memberships).values([
    { orgId: org.id, userId: jerry.id, role: "owner" },
    { orgId: org.id, userId: other.id, role: "member" },
    { orgId: org.id, userId: viewer.id, role: "viewer" },
    { orgId: elsewhere.id, userId: outsider.id, role: "owner" },
  ]);
  await d.insert(sessions).values([
    { id: "sess-jerry", userId: jerry.id, expiresAt: new Date(Date.now() + 3600_000) },
    { id: "sess-other", userId: other.id, expiresAt: new Date(Date.now() + 3600_000) },
    { id: "sess-viewer", userId: viewer.id, expiresAt: new Date(Date.now() + 3600_000) },
    { id: "sess-outsider", userId: outsider.id, expiresAt: new Date(Date.now() + 3600_000) },
  ]);
  id.other = other.id;
  const estate = (await d.insert(estates).values({ orgId: org.id, name: "acme", installationId: 1 }).returning())[0]!;
  const repo = (await d.insert(repos).values({ orgId: org.id, estateId: estate.id, ghNodeId: "R1", fullName: "acme/app" }).returning())[0]!;
  id.repo = repo.id;
  id.org = org.id;
  // Jerry's own subscription token: Shape runs on the token of the person typing.
  await savePersonalToken(deps, jerry.id, "claude-token");
});

afterEach(() => vi.unstubAllGlobals());

/** Answer the orchestrator's /ask and GitHub's issue creation; record every call. */
/** The orchestrator and GitHub. `legacy`: an orchestrator without /asks, answering only on the waiting /ask. */
function stubNetwork(answer: string, ask: { session?: string; resumed?: boolean } = {}, delayMs = 0, legacy = false) {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ url: String(url), body });
      const answered = { answer, model: "claude-opus-5", usage: { input_tokens: 10, output_tokens: 20 }, ...ask };
      if (String(url) === `${ORCH}/ask`) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        return new Response(JSON.stringify(answered), { status: 200, headers: { "content-type": "application/json" } });
      }
      // The background ask: accepted at once, done when next looked at.
      if (String(url) === `${ORCH}/asks`) {
        if (legacy) return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 });
        return new Response(JSON.stringify({ id: body!.id, status: "running" }), { status: 202, headers: { "content-type": "application/json" } });
      }
      const polled = new RegExp(`^${ORCH}/asks/([^/]+)$`).exec(String(url));
      if (polled) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        return new Response(JSON.stringify({ id: polled[1], status: "done", ...answered }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const repoIssues = /\/repos\/acme\/(app|web)\/issues$/.exec(String(url));
      if (repoIssues) {
        const repo = repoIssues[1];
        return new Response(JSON.stringify({ number: 77, html_url: `https://github.com/acme/${repo}/issues/77`, node_id: "I77", title: "x", state: "open", labels: [] }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404, statusText: "Not Found" });
    }),
  );
  return calls;
}

/** POST a message (202, pending), then wait for the background answer. */
async function say(convId: string, payload: Record<string, unknown>, cookie = jerryCookie) {
  const res = await app.inject({ method: "POST", url: `/api/shape/${convId}/messages`, headers: headers(cookie), payload });
  await settlePendingAnswers();
  return res;
}

/** POST the spec (202), then wait for it to be written. */
async function writeSpec(convId: string) {
  const res = await app.inject({ method: "POST", url: `/api/shape/${convId}/spec`, headers: headers(jerryCookie), payload: {} });
  await settlePendingAnswers();
  return res;
}

async function view(convId: string, cookie = jerryCookie) {
  return (await app.inject({ method: "GET", url: `/api/shape/${convId}`, headers: { cookie } })).json();
}

/** What the orchestrator writes for a requirement: the form, then the OpenSpec draft. */
const REQUIREMENT = [
  "## Problem / need\nA calling status column.",
  "## Desired outcome\n- Setters see who was called today.",
  "## Affected repositories\n- acme/app: the leads page.",
  "## Rough size\nFeature (single repo)",
  "## Open questions\nNone",
  "## Mockups\nMock 1 — the leads page with the column.",
  "## OpenSpec change: calling-status-column",
  "````openspec proposal.md\n## Why\nSetters call the same lead twice.\n\n## Interpretations taken\n1. Today means the setter's own day.\n````",
  "````openspec specs/lead-calling-status/spec.md\n## ADDED Requirements\n\n### Requirement: Calling status\nThe leads page SHALL show today's calling status.\n\n#### Scenario: A lead called today\n- **WHEN** a setter calls a lead\n- **THEN** it shows Called today\n````",
].join("\n\n");

describe("liftTitle", () => {
  it("takes the last title line out of the answer and tidies it", () => {
    expect(liftTitle("The booking came first.\n\n<!-- title: \"Appointments booked before the lead agreed.\" -->\n")).toEqual({
      body: "The booking came first.",
      title: "Appointments booked before the lead agreed",
    });
    expect(liftTitle("No name here.")).toEqual({ body: "No name here.", title: null });
    expect(liftTitle("A\n<!-- title:   -->")).toEqual({ body: "A", title: null });
    expect(liftTitle(`x\n<!-- title: ${"w".repeat(100)} -->`).title).toHaveLength(78);
  });
});

describe("splitMocks", () => {
  it("lifts ```html fences out of the prose and leaves a pointer", () => {
    const { text, mocks } = splitMocks("Here it is.\n\n```html\n<!doctype html><p>hi</p>\n```\n\n- one assumption");
    expect(mocks).toEqual([{ html: "<!doctype html><p>hi</p>\n" }]);
    expect(text).toContain("Mock 1 — shown below");
    expect(text).not.toContain("<!doctype");
  });

  it("lifts ```mermaid fences out as diagrams, after the mocks", () => {
    const { text, mocks, diagrams } = splitMocks("The flow.\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\n```html\n<p>m</p>\n```\n\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```");
    expect(mocks).toHaveLength(1);
    expect(diagrams).toEqual([{ code: "flowchart TD\n  A --> B" }, { code: "sequenceDiagram\n  A->>B: hi" }]);
    expect(text).toContain("Diagram 1 — shown below");
    expect(text).toContain("Diagram 2 — shown below");
    expect(text).not.toContain("flowchart");
  });
});

describe("Shape", () => {
  it("runs a conversation from idea to issue", async () => {
    // Create.
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    expect(created.statusCode).toBe(200);
    const convId = (created.json() as { id: string }).id;
    id.conv = convId;

    // Attach a screenshot.
    const att = await app.inject({
      method: "POST",
      url: `/api/shape/${convId}/attachments`,
      headers: headers(jerryCookie),
      payload: { name: "leads page.png", mime: "image/png", dataB64: PNG_B64 },
    });
    expect(att.statusCode).toBe(200);
    const attachment = att.json() as { id: string; name: string; url: string };
    expect(attachment.name).toBe("leads_page.png");
    expect(attachment.url).toBe(`/api/shape/attachments/${attachment.id}`);

    // First message: the orchestrator gets the image, shape mode, and the instructions.
    // The answer takes a moment, as a real one does, so the pending state is visible.
    let calls = stubNetwork("I see the leads table.\n\n```html\n<!doctype html><html><body><h1>Leads</h1></body></html>\n```\n\n```mermaid\nflowchart LR\n  A[\"Leads page\"] --> B[\"Status column\"]\n```\n\n- Assumed a 30-day default.", {}, 150);
    // The request comes back at once with a pending answer; the work runs behind it.
    const sent = await app.inject({
      method: "POST",
      url: `/api/shape/${convId}/messages`,
      headers: headers(jerryCookie),
      payload: { text: "Show the calling status on the leads page", attachmentIds: [attachment.id] },
    });
    expect(sent.statusCode).toBe(202);
    const accepted = sent.json() as { message: { id: string; role: string; status: string; body: string }; conversation: { title: string } };
    expect(accepted.message).toMatchObject({ role: "assistant", status: "pending", body: "" });
    expect(accepted.conversation.title).toBe("Show the calling status on the leads page");
    // A second question while one is being answered is refused.
    const busy = await say(convId, { text: "And?" });
    expect(busy.statusCode).toBe(409);
    await settlePendingAnswers();
    const ask = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(ask.body).toMatchObject({ owner: "acme", repo: "app", mode: "shape", claude_code_oauth_token: "claude-token" });
    expect(ask.body!.images).toEqual([{ name: "leads_page.png", mime: "image/png", data_b64: PNG_B64 }]);
    expect(String(ask.body!.instructions)).toContain("self-contained HTML document");

    // The conversation reads back with both messages, the attachment and the mock, the answer done.
    const got = await app.inject({ method: "GET", url: `/api/shape/${convId}`, headers: { cookie: jerryCookie } });
    const shown = got.json() as {
      conversation: { title: string; repo: string };
      messages: Array<{ id: string; role: string; status: string; bodyHtml: string; attachments: Array<{ url: string }>; mocks: Array<{ html: string }>; diagrams: Array<{ code: string }> }>;
    };
    expect(shown.conversation.repo).toBe("acme/app");
    expect(shown.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(shown.messages[0]!.attachments[0]!.url).toBe(attachment.url);
    expect(shown.messages[1]!.id).toBe(accepted.message.id);
    expect(shown.messages[1]!.status).toBe("done");
    expect(shown.messages[1]!.mocks[0]!.html).toContain("<h1>Leads</h1>");
    // The diagram is drawn by the page, not flattened into chains in the prose.
    expect(shown.messages[1]!.diagrams).toEqual([{ code: 'flowchart LR\n  A["Leads page"] --> B["Status column"]' }]);
    expect(shown.messages[1]!.bodyHtml).toContain("Diagram 1 — shown below");
    expect(shown.messages[1]!.bodyHtml).not.toContain("Status column");
    expect(shown.messages[1]!.bodyHtml).toContain("I see the leads table.");
    expect(shown.messages[1]!.bodyHtml).not.toContain("<h1>Leads</h1>");

    // The attachment serves its bytes to the team, and to no one outside it.
    const bytes = await app.inject({ method: "GET", url: attachment.url, headers: { cookie: jerryCookie } });
    expect(bytes.statusCode).toBe(200);
    expect(bytes.headers["content-type"]).toBe("image/png");
    expect(bytes.rawPayload.length).toBe(12);
    expect((await app.inject({ method: "GET", url: attachment.url, headers: { cookie: otherCookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: attachment.url, headers: { cookie: outsiderCookie } })).statusCode).toBe(404);

    // Second message: the orchestrator reported no session, so it starts
    // cold again and carries the earlier turns as context.
    calls = stubNetwork("Where it would live: the leads list component.");
    await say(convId, { text: "Where would that live in the code?" });
    const second = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(String(second.body!.context)).toContain("Person: Show the calling status on the leads page");
    expect(String(second.body!.context)).toContain("You: I see the leads table.");
    expect(second.body!.images).toBeUndefined();
    expect(second.body!.session).toBeUndefined();
    expect(second.body!.conversation).toBe(convId);

    // The requirement.
    calls = stubNetwork(REQUIREMENT);
    const spec = await app.inject({ method: "POST", url: `/api/shape/${convId}/spec`, headers: headers(jerryCookie), payload: {} });
    expect(spec.statusCode).toBe(202);
    expect(spec.json()).toEqual({ specStatus: "pending" });
    await settlePendingAnswers();
    expect((await view(convId)).conversation).toMatchObject({ specStatus: "done", specError: null });
    expect(String((await view(convId)).conversation.spec)).toContain("## OpenSpec change: calling-status-column");
    const specAsk = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(String(specAsk.body!.instructions)).toContain("## Open questions");
    expect(String(specAsk.body!.instructions)).toContain("#### Scenario: <name>");
    expect(String(specAsk.body!.context)).toContain("Mock 1:");

    // The person edits it.
    const edited = await app.inject({ method: "PUT", url: `/api/shape/${convId}/spec`, headers: headers(jerryCookie), payload: { spec: REQUIREMENT.replace("A calling status column.", "A calling status column, sortable.") } });
    expect(edited.statusCode).toBe(200);

    // Open as work: an issue with the labels, the spec, and the mock folded in.
    calls = stubNetwork("");
    const work = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers(jerryCookie), payload: { title: "Calling status on the leads page", fast: true } });
    expect(work.statusCode).toBe(200);
    expect(work.json()).toMatchObject({ number: 77, htmlUrl: "https://github.com/acme/app/issues/77" });
    const create = calls.find((c) => c.url.endsWith("/repos/acme/app/issues"))!;
    expect(create.body!.labels).toEqual(["factory:intake", "factory:expedite"]);
    const body = String(create.body!.body);
    expect(body.startsWith("## Problem / need\nA calling status column, sortable.")).toBe(true);
    // The OpenSpec draft: each file in its own fold, ready for the Intake Analyst.
    expect(body).toContain("## OpenSpec draft");
    expect(body).toContain("`openspec/changes/<this issue's number>-calling-status-column/`");
    expect(body).toContain("<!-- openspec-draft: calling-status-column -->");
    expect(body).toContain("<details><summary><code>proposal.md</code></summary>\n\n````markdown\n## Why\nSetters call the same lead twice.");
    expect(body).toContain("<details><summary><code>specs/lead-calling-status/spec.md</code></summary>");
    expect(body).toContain("#### Scenario: A lead called today");
    expect(body).not.toContain("````openspec");
    expect(body).toContain("## Mockups");
    expect(body).toContain("<details><summary>Mock 1</summary>");
    expect(body).toContain("<h1>Leads</h1>");
    expect(body).toContain('## Diagrams\n\n**Diagram 1**\n\n```mermaid\nflowchart LR\n  A["Leads page"] --> B["Status column"]\n```');
    expect(body).toContain(`## Attachments`);
    expect(body).toContain(`https://sf.example.com/api/shape/attachments/${attachment.id}`);

    const after = await app.inject({ method: "GET", url: "/api/shape", headers: { cookie: jerryCookie } });
    const list = (after.json() as { conversations: Array<{ title: string; hasSpec: boolean; issueUrl: string | null }> }).conversations;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: "Calling status on the leads page", hasSpec: true, issueUrl: "https://github.com/acme/app/issues/77" });
  });

  it("opens a conversation to the team, and to no one outside it", async () => {
    const theirs = await view(id.conv!, otherCookie);
    expect(theirs.conversation).toMatchObject({ id: id.conv, mine: false, owner: "jerry" });
    expect(theirs.messages[0]).toMatchObject({ role: "user", author: "jerry", mine: false });
    // Their own list is theirs; the team's lists Jerry's, with whose it is.
    expect((await app.inject({ method: "GET", url: "/api/shape", headers: { cookie: otherCookie } })).json()).toEqual({ conversations: [] });
    const team = (await app.inject({ method: "GET", url: "/api/shape?who=team", headers: { cookie: otherCookie } })).json() as { conversations: Array<{ id: string; mine: boolean; owner: string }> };
    expect(team.conversations).toEqual([expect.objectContaining({ id: id.conv, mine: false, owner: "jerry" })]);
    expect((await app.inject({ method: "GET", url: "/api/shape?who=team", headers: { cookie: jerryCookie } })).json()).toEqual({ conversations: [] });
    // Only its starter removes it.
    expect((await app.inject({ method: "DELETE", url: `/api/shape/${id.conv}`, headers: { cookie: otherCookie, "x-console-csrf": "1" } })).statusCode).toBe(404);
    // A viewer reads it but does not add to it.
    expect((await view(id.conv!, viewerCookie)).conversation.id).toBe(id.conv);
    expect((await app.inject({ method: "POST", url: `/api/shape/${id.conv}/messages`, headers: headers(viewerCookie), payload: { text: "hi" } })).statusCode).toBe(403);
    // Another organisation never sees it.
    expect((await app.inject({ method: "GET", url: `/api/shape/${id.conv}`, headers: { cookie: outsiderCookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/shape?who=team", headers: { cookie: outsiderCookie } })).json()).toEqual({ conversations: [] });
  });

  it("lets a teammate ask in a conversation and open its work under their own name", async () => {
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    const convId = (created.json() as { id: string }).id;
    // The teammate has no subscription token yet: they are asked to add theirs, not given Jerry's.
    stubNetwork("unused");
    expect((await say(convId, { text: "What breaks if leads have no phone?" }, otherCookie)).statusCode).not.toBe(202);
    await savePersonalToken(deps, id.other!, "other-claude-token");
    stubNetwork("Calls to them are skipped.");
    expect((await say(convId, { text: "What breaks if leads have no phone?" }, otherCookie)).statusCode).toBe(202);
    const shown = await view(convId, jerryCookie);
    expect(shown.messages[0]).toMatchObject({ role: "user", author: "other", mine: false });
    expect(shown.messages[1]).toMatchObject({ role: "assistant", status: "done" });

    stubNetwork(REQUIREMENT);
    expect((await app.inject({ method: "POST", url: `/api/shape/${convId}/spec`, headers: headers(otherCookie), payload: {} })).statusCode).toBe(202);
    await settlePendingAnswers();
    const calls = stubNetwork("");
    const work = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers(otherCookie), payload: { title: "Skip leads with no phone" } });
    expect(work.statusCode).toBe(200);
    expect(calls.some((c) => c.url.endsWith("/repos/acme/app/issues"))).toBe(true);
    // The work is theirs: the factory runs it on their subscription.
    const added = await deps.dbh.db.select().from(auditLog).where(eq(auditLog.action, "work.add"));
    expect(added.at(-1)!.actorUserId).toBe(id.other);
  });

  it("refuses an attachment that is not an image or is too large", async () => {
    const pdf = await app.inject({ method: "POST", url: `/api/shape/${id.conv}/attachments`, headers: headers(jerryCookie), payload: { name: "a.pdf", mime: "application/pdf", dataB64: PNG_B64 } });
    expect(pdf.statusCode).toBe(400);
    const big = await app.inject({
      method: "POST",
      url: `/api/shape/${id.conv}/attachments`,
      headers: headers(jerryCookie),
      payload: { name: "big.png", mime: "image/png", dataB64: Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64") },
    });
    expect(big.statusCode).toBe(413);
  });

  it("asks the person for their own subscription token when they have none", async () => {
    const d = deps.dbh.db;
    const jerry = (await d.select().from(users).where(eq(users.login, "jerry")).limit(1))[0]!;
    await d.delete(userAgentTokens).where(eq(userAgentTokens.userId, jerry.id));
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    const conv = (created.json() as { id: string }).id;
    const res = await app.inject({ method: "POST", url: `/api/shape/${conv}/messages`, headers: headers(jerryCookie), payload: { text: "hello" } });
    // The database is shared by the file's tests: put Jerry's token back.
    await savePersonalToken(deps, jerry.id, "claude-token");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ needsToken: true });
    expect(res.json().error).toContain("subscription token");
    void issues;
    void orgs;
    void estates;
    void memberships;
    void repos;
  });

  it("records who asked: the orchestrator fetches the asker's token by ask id", async () => {
    const calls = stubNetwork("Noted.");
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    const conv = (created.json() as { id: string }).id;
    await app.inject({ method: "POST", url: `/api/shape/${conv}/messages`, headers: headers(jerryCookie), payload: { text: "A page for tomorrow's calls" } });
    await settlePendingAnswers();
    const ask = calls.find((c) => c.url === `${ORCH}/asks`)!;
    const askId = String(ask.body!.id);
    const jerry = (await deps.dbh.db.select().from(users).where(eq(users.login, "jerry")).limit(1))[0]!;
    const row = (await deps.dbh.db.select().from(askOwners).where(eq(askOwners.askId, askId)))[0];
    expect(row?.userId).toBe(jerry.id);
    const served = await app.inject({ method: "GET", url: `/api/orchestrator/credential?ask=${askId}`, headers: { authorization: "Bearer dispatch-token" } });
    expect(served.statusCode).toBe(200);
    expect(served.json()).toEqual({ env: { CLAUDE_CODE_OAUTH_TOKEN: "claude-token" }, user: { login: "jerry", name: "jerry" } });
  });
});

describe("Shape about an epic, and the project around a fresh idea", () => {
  it("runs on the epic's branch with its documents in front, and checks the project's other repos out beside it", async () => {
    const d = deps.dbh.db;
    const project = (await d.insert(projects).values({ orgId: id.org!, name: "Acme" }).returning())[0]!;
    await d.update(repos).set({ projectId: project.id, factoryEnabled: true }).where(eq(repos.id, id.repo!));
    const estate = (await d.select().from(estates).where(eq(estates.orgId, id.org!)).limit(1))[0]!;
    await d.insert(repos).values({ orgId: id.org!, estateId: estate.id, ghNodeId: "R-web", fullName: "acme/web", projectId: project.id, factoryEnabled: true });
    await d.insert(repos).values({ orgId: id.org!, estateId: estate.id, ghNodeId: "R-off", fullName: "acme/off", projectId: project.id, factoryEnabled: false });
    const epic = (
      await d
        .insert(issues)
        .values({ orgId: id.org!, repoId: id.repo!, ghNodeId: "I35", number: 35, title: "Day-wise calling performance", state: "open", kind: "epic", factoryState: "factory:design-approved", ghUpdatedAt: new Date() })
        .returning()
    )[0]!;
    const change = (await d.insert(changes).values({ orgId: id.org!, estateId: estate.id, epicIssueId: epic.id, slug: "35-daywise" }).returning())[0]!;
    await d.insert(changeArtifacts).values({ orgId: id.org!, changeId: change.id, repoId: id.repo!, kind: "proposal", path: "openspec/changes/35-daywise/proposal.md", latestSha: "abc1234" });
    await d.insert(artifactCache).values({ orgId: id.org!, repoId: id.repo!, path: "openspec/changes/35-daywise/proposal.md", commitSha: "abc1234", encryptedContent: encryptSecret("## Why\nSetters cannot see the day's bookings.", MASTER_KEY) });

    // About the epic.
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { epicId: epic.id } });
    expect(created.statusCode).toBe(200);
    const convId = (created.json() as { id: string }).id;
    const got = await app.inject({ method: "GET", url: `/api/shape/${convId}`, headers: { cookie: jerryCookie } });
    expect((got.json() as { conversation: { epic: unknown; repo: string } }).conversation).toMatchObject({
      repo: "acme/app",
      epic: { id: epic.id, number: 35, title: "Day-wise calling performance", state: "factory:design-approved" },
    });
    const listed = await app.inject({ method: "GET", url: `/api/shape?epicId=${epic.id}`, headers: { cookie: jerryCookie } });
    expect((listed.json() as { conversations: Array<{ id: string; epic: { number: number } }> }).conversations).toMatchObject([{ id: convId, epic: { number: 35 } }]);

    let calls = stubNetwork("Two tasks are left.");
    const sent = await say(convId, { text: "What is left before this ships?" });
    expect(sent.statusCode).toBe(202);
    const ask = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(ask.body).toMatchObject({ branch: "factory/epic-35", mode: "shape", repos: [{ owner: "acme", repo: "web", branch: "factory/epic-35" }] });
    const context = String(ask.body!.context);
    expect(context).toContain("The epic's documents:");
    expect(context).toContain("Setters cannot see the day's bookings.");
    expect(context.indexOf("The epic's documents:")).toBeLessThan(context.indexOf("(the conversation starts here)"));
    expect(context).toContain('epic #35, "Day-wise calling performance"');

    // The spec runs on the branch too, with the documents.
    calls = stubNetwork("## What should be built?\nA change to the epic.");
    const spec = await writeSpec(convId);
    expect(spec.statusCode).toBe(202);
    const specAsk = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(specAsk.body).toMatchObject({ branch: "factory/epic-35", repos: [{ owner: "acme", repo: "web", branch: "factory/epic-35" }] });
    expect(String(specAsk.body!.context)).toContain("Setters cannot see the day's bookings.");

    // A fresh idea in the same project: no branch, no documents, the siblings on their default branch.
    const fresh = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    const freshId = (fresh.json() as { id: string }).id;
    calls = stubNetwork("From main.");
    await say(freshId, { text: "Where do leads live?" });
    const freshAsk = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(freshAsk.body!.branch).toBeUndefined();
    expect(freshAsk.body!.repos).toEqual([{ owner: "acme", repo: "web", branch: null }]);
    expect(String(freshAsk.body!.context)).not.toContain("The epic's documents:");
    expect((await app.inject({ method: "GET", url: `/api/shape/${freshId}`, headers: { cookie: jerryCookie } })).json().conversation.epic).toBeNull();
  });

  it("spans the project: the first repo is home, the session is told about all of them, and the work opens where the person picks", async () => {
    const d = deps.dbh.db;
    const project = (await d.select().from(projects).where(eq(projects.name, "Acme")).limit(1))[0]!;
    const web = (await d.select().from(repos).where(eq(repos.fullName, "acme/web")).limit(1))[0]!;

    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { projectId: project.id } });
    expect(created.statusCode).toBe(200);
    const convId = (created.json() as { id: string }).id;
    const got = (await view(convId)) as { conversation: { scope: string; repo: string; project: { name: string; repos: Array<{ fullName: string }> } } };
    expect(got.conversation).toMatchObject({ scope: "project", repo: "acme/app", project: { name: "Acme", repos: [{ fullName: "acme/app" }, { fullName: "acme/web" }] } });
    const listed = (await app.inject({ method: "GET", url: "/api/shape", headers: { cookie: jerryCookie } })).json() as { conversations: Array<{ id: string; scope: string; projectName: string }> };
    expect(listed.conversations.find((c) => c.id === convId)).toMatchObject({ scope: "project", projectName: "Acme" });

    let calls = stubNetwork("Both.");
    await say(convId, { text: "Where do leads live, and which app shows them?" });
    const ask = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(ask.body).toMatchObject({ owner: "acme", repo: "app", repos: [{ owner: "acme", repo: "web", branch: null }] });
    const context = String(ask.body!.context);
    expect(context).toContain("Project: Acme, repositories acme/app, acme/web.");
    expect(context).toContain("acme/web are checked out beside it");

    calls = stubNetwork("## What should be built?\nA shared status across both apps.");
    await writeSpec(convId);
    expect(String(calls.find((c) => c.url === `${ORCH}/asks`)!.body!.context)).toContain("say which repositories change");

    // Not a repository of the project → refused; a repository of it → the issue opens there and it becomes home.
    const elsewhere = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers(jerryCookie), payload: { title: "Shared status", repoId: "00000000-0000-0000-0000-000000000000" } });
    expect(elsewhere.statusCode).toBe(400);
    calls = stubNetwork("");
    const opened = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers(jerryCookie), payload: { title: "Shared status", repoId: web.id } });
    expect(opened.statusCode).toBe(200);
    expect(opened.json()).toMatchObject({ number: 77, htmlUrl: "https://github.com/acme/web/issues/77" });
    expect(calls.some((c) => c.url.endsWith("/repos/acme/web/issues"))).toBe(true);
    expect(((await view(convId)) as { conversation: { repo: string } }).conversation.repo).toBe("acme/web");

    // An idea about one repository cannot be sent to another.
    const single = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    const singleId = (single.json() as { id: string }).id;
    await d.update(shapeConversations).set({ spec: "## What should be built?\nOne thing." }).where(eq(shapeConversations.id, singleId));
    const moved = await app.inject({ method: "POST", url: `/api/shape/${singleId}/work`, headers: headers(jerryCookie), payload: { title: "One thing", repoId: web.id } });
    expect(moved.statusCode).toBe(400);
  });
});

describe("Shape resumes its Claude session", () => {
  it("sends the session back and only the header, and starts cold again when the orchestrator could not resume", async () => {
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    const convId = (created.json() as { id: string }).id;

    // First message: no session yet, full grounding; the orchestrator opens s1.
    let calls = stubNetwork("The leads table has no status column.", { session: "s1", resumed: false });
    await say(convId, { text: "What does the leads page show?" });
    const first = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(first.body!.session).toBeUndefined();
    expect(first.body!.conversation).toBe(convId);
    expect(String(first.body!.context)).toContain("the conversation starts here");

    // Second message: s1 is resumed, so only the header travels.
    calls = stubNetwork("It would go beside the name.", { session: "s1", resumed: true });
    await say(convId, { text: "Where would a status column go?" });
    const second = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(second.body!.session).toBe("s1");
    expect(String(second.body!.context)).toContain("Repository: acme/app");
    expect(String(second.body!.context)).not.toContain("Person:");
    expect(String(second.body!.context)).not.toContain("What does the leads page show?");

    // Third message: the workspace was gone, the orchestrator started cold
    // and opened s2 — the next message resumes s2 and carries no transcript.
    calls = stubNetwork("Starting again: the leads table has no status column.", { session: "s2", resumed: false });
    await say(convId, { text: "And the filters?" });
    const third = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(third.body!.session).toBe("s1");
    calls = stubNetwork("Filters stay.", { session: "s2", resumed: true });
    await say(convId, { text: "Thanks." });
    const fourth = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(fourth.body!.session).toBe("s2");

    // An orchestrator that reports no session at all leaves the next message cold with the transcript.
    calls = stubNetwork("No session here.");
    await say(convId, { text: "Once more." });
    calls = stubNetwork("Cold again.");
    await say(convId, { text: "Still here?" });
    const sixth = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(sixth.body!.session).toBeUndefined();
    expect(String(sixth.body!.context)).toContain("Person: What does the leads page show?");

    // The spec reuses the workspace but never a session.
    calls = stubNetwork("## What should be built?\nA column.\n\n## Why / who it is for\nSetters.\n\n## Context / constraints\nNone.\n\n## Out of scope\nNone.\n\n## Open questions\nNone\n\n## Mockups\nNone");
    await writeSpec(convId);
    const specAsk = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(specAsk.body!.conversation).toBe(convId);
    expect(specAsk.body!.session).toBeUndefined();
    expect(String(specAsk.body!.context)).toContain("Person: What does the leads page show?");
  });
});

describe("Shape from a planner item reads the item on every answer", () => {
  it("sends a comment added after the conversation started, even on a resumed session (design D6)", async () => {
    const d = deps.dbh.db;
    const item = (
      await d
        .insert(plannerItems)
        .values({ orgId: id.org!, title: "Callback reminders", kind: "idea", priority: "high", status: "new", reportedBy: "Internal", reportedOn: "2026-11-16" })
        .returning()
    )[0]!;
    await d.insert(plannerComments).values({ orgId: id.org!, itemId: item.id, entry: "comment", authorKind: "import", authorName: "Sheet import", body: "16-Nov: asked by the sales team" });
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo, plannerItemId: item.id } });
    expect(created.statusCode).toBe(200);
    const convId = (created.json() as { id: string }).id;

    // Cold start: the item and its comments travel with the full grounding.
    let calls = stubNetwork("Reminders could go by SMS.", { session: "p1", resumed: false });
    await say(convId, { text: "What is this item about?" });
    const first = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(first.body!.session).toBeUndefined();
    expect(String(first.body!.context)).toContain("Title: Callback reminders");
    expect(String(first.body!.context)).toContain("16-Nov: asked by the sales team");

    // A teammate adds a comment; the next message resumes p1 and still sees it.
    await d.insert(plannerComments).values({ orgId: id.org!, itemId: item.id, entry: "comment", authorKind: "person", authorName: "other", body: "17-Nov: wants SMS too" });
    calls = stubNetwork("The team wants SMS.", { session: "p1", resumed: true });
    await say(convId, { text: "What did the team add?" });
    const second = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(second.body!.session).toBe("p1");
    expect(String(second.body!.context)).toContain("Repository: acme/app");
    expect(String(second.body!.context)).toContain("17-Nov: wants SMS too");
    expect(String(second.body!.context)).not.toContain("Person:");
  });
});

describe("Shape answers in the background", () => {
  it("marks a failed answer failed with the reason, retries it, and settles work a restart lost", async () => {
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    const convId = (created.json() as { id: string }).id;

    // The orchestrator refuses: the row ends failed, the question stays.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ detail: "No model in the preference chain for 'ask' is accessible" }), { status: 503, headers: { "content-type": "application/json" } })),
    );
    const sent = await say(convId, { text: "Why is the panel empty?" });
    expect(sent.statusCode).toBe(202);
    let v = await view(convId);
    expect(v.messages.map((m: { role: string; status: string }) => [m.role, m.status])).toEqual([
      ["user", "done"],
      ["assistant", "failed"],
    ]);
    expect(String(v.messages[1].error)).toContain("No model in the preference chain");
    const failedId = v.messages[1].id as string;

    // Try again: the same question, answered this time.
    const calls = stubNetwork("Because no appointment has synced yet.");
    const retry = await app.inject({ method: "POST", url: `/api/shape/${convId}/messages/${failedId}/retry`, headers: headers(jerryCookie), payload: {} });
    expect(retry.statusCode).toBe(202);
    expect((retry.json() as { message: { id: string; status: string } }).message).toMatchObject({ id: failedId, status: "pending" });
    await settlePendingAnswers();
    expect(calls.find((c) => c.url === `${ORCH}/asks`)!.body!.question).toBe("Why is the panel empty?");
    v = await view(convId);
    expect(v.messages[1]).toMatchObject({ id: failedId, status: "done", error: null });
    expect(String(v.messages[1].bodyHtml)).toContain("Because no appointment has synced yet.");

    // A retry long after the first send keeps the row, and its createdAt; it
    // is still being answered, so reading the thread must not call it lost.
    const d = deps.dbh.db;
    await d
      .update(shapeMessages)
      .set({ status: "failed", error: "fetch failed", createdAt: new Date(Date.now() - 20 * 60_000) })
      .where(eq(shapeMessages.id, failedId));
    await d
      .update(shapeMessages)
      .set({ createdAt: new Date(Date.now() - 21 * 60_000) })
      .where(eq(shapeMessages.id, v.messages[0].id as string));
    stubNetwork("Found it in the logs.", {}, 200);
    const late = await app.inject({ method: "POST", url: `/api/shape/${convId}/messages/${failedId}/retry`, headers: headers(jerryCookie), payload: {} });
    expect(late.statusCode).toBe(202);
    v = await view(convId);
    expect(v.messages[1]).toMatchObject({ id: failedId, status: "pending", error: null });
    await settlePendingAnswers();
    v = await view(convId);
    expect(v.messages[1]).toMatchObject({ id: failedId, status: "done", error: null });

    // A pending row older than 15 minutes belongs to a process that is gone.
    const stale = (
      await d
        .insert(shapeMessages)
        .values({ orgId: id.org!, conversationId: convId, role: "assistant", body: "", status: "pending", createdAt: new Date(Date.now() - 20 * 60_000) })
        .returning()
    )[0]!;
    await d.update(shapeConversations).set({ specStatus: "pending", updatedAt: new Date(Date.now() - 20 * 60_000) }).where(eq(shapeConversations.id, convId));
    await settleStale(d);
    v = await view(convId);
    const settled = v.messages.find((m: { id: string }) => m.id === stale.id);
    expect(settled).toMatchObject({ status: "failed", error: "The answer was lost, probably in a restart. Send it again." });
    expect(v.conversation).toMatchObject({ specStatus: "failed" });
    expect(String(v.conversation.specError)).toContain("interrupted");
  });
});

describe("Shape answers are background asks on the orchestrator", () => {
  /** An orchestrator whose asks the test moves along by hand. */
  function orchestrator() {
    const asks = new Map<string, Record<string, unknown>>();
    const submitted: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
        if (String(url) === `${ORCH}/asks`) {
          const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
          submitted.push(body);
          asks.set(String(body.id), { id: body.id, status: "running" });
          return json(202, { id: body.id, status: "running" });
        }
        const polled = new RegExp(`^${ORCH}/asks/([^/]+)$`).exec(String(url));
        if (polled) {
          const got = asks.get(polled[1]!);
          return got ? json(200, got) : json(404, { detail: "no such ask" });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );
    return { asks, submitted };
  }

  async function newConversation() {
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    return (created.json() as { id: string }).id;
  }

  async function send(convId: string, text: string) {
    const res = await app.inject({ method: "POST", url: `/api/shape/${convId}/messages`, headers: headers(jerryCookie), payload: { text } });
    expect(res.statusCode).toBe(202);
    while (pendingAnswers.size > 0) await Promise.all([...pendingAnswers]);
  }

  it("keeps an answer pending for as long as the orchestrator is writing it, however old, and collects it when done", async () => {
    const orch = orchestrator();
    const convId = await newConversation();
    await send(convId, "Why were three reschedule messages sent?");
    expect(orch.submitted).toHaveLength(1);
    const askId = String(orch.submitted[0]!.id);
    expect(orch.submitted[0]).toMatchObject({ mode: "shape", conversation: convId, question: "Why were three reschedule messages sent?" });

    // Twenty minutes on, still being written: neither the read of the thread
    // nor a collection round calls it lost.
    await deps.dbh.db
      .update(shapeMessages)
      .set({ createdAt: sql`${shapeMessages.createdAt} - interval '20 minutes'` })
      .where(eq(shapeMessages.conversationId, convId));
    await settleStale(deps.dbh.db);
    let v = await view(convId);
    expect(v.messages[1]).toMatchObject({ status: "pending" });
    await settlePendingAnswers(); // gives up after its rounds while the ask runs
    expect((await view(convId)).messages[1]).toMatchObject({ status: "pending" });

    orch.asks.set(askId, { id: askId, status: "done", answer: "The sweep ran in two workers.", model: "m", usage: { input_tokens: 1, output_tokens: 2 }, session: "sess-9" });
    await settlePendingAnswers();
    v = await view(convId);
    expect(v.messages[1]).toMatchObject({ status: "done", error: null });
    expect(String(v.messages[1].bodyHtml)).toContain("The sweep ran in two workers.");
    const [conv] = await deps.dbh.db.select().from(shapeConversations).where(eq(shapeConversations.id, convId));
    expect(conv!.askSession).toContain("sess-9");
  });

  it("says when a question waits for a free session, and stops saying so once its turn comes", async () => {
    const orch = orchestrator();
    const convId = await newConversation();
    await send(convId, "Why do the dates reset?");
    const askId = String(orch.submitted[0]!.id);
    orch.asks.set(askId, { id: askId, status: "running", queued: true });
    await settlePendingAnswers();
    expect((await view(convId)).messages[1]).toMatchObject({ status: "pending", queued: true });

    orch.asks.set(askId, { id: askId, status: "running", queued: false });
    await settlePendingAnswers();
    expect((await view(convId)).messages[1]).toMatchObject({ status: "pending", queued: false });

    // An orchestrator that predates `queued` never claims a queue.
    orch.asks.set(askId, { id: askId, status: "running" });
    await settlePendingAnswers();
    expect((await view(convId)).messages[1]).toMatchObject({ status: "pending", queued: false });

    orch.asks.set(askId, { id: askId, status: "done", answer: "Never saved.", model: "m", usage: {} });
    await settlePendingAnswers();
    const done = (await view(convId)).messages[1];
    expect(done).toMatchObject({ status: "done" });
    expect(done).not.toHaveProperty("queued");
  });

  it("says when the fix plan waits for a free session, and never calls it interrupted while it does", async () => {
    const orch = orchestrator();
    const convId = await newConversation();
    await send(convId, "Why do the dates reset?");
    const answerId = String(orch.submitted[0]!.id);
    orch.asks.set(answerId, { id: answerId, status: "done", answer: "Never saved.", model: "m", usage: {} });
    await settlePendingAnswers();

    const res = await app.inject({ method: "POST", url: `/api/shape/${convId}/spec`, headers: headers(jerryCookie), payload: {} });
    expect(res.statusCode).toBe(202);
    await vi.waitFor(() => expect(orch.submitted).toHaveLength(2));
    const specId = String(orch.submitted[1]!.id);
    const conversation = async () => (await view(convId)).conversation;
    try {
      orch.asks.set(specId, { id: specId, status: "running", queued: true });
      await vi.waitFor(async () => expect(await conversation()).toMatchObject({ specStatus: "pending", specQueued: true }), { timeout: 5_000 });

      // Twenty minutes in the queue: still waiting, not lost.
      await deps.dbh.db.update(shapeConversations).set({ updatedAt: new Date(Date.now() - 20 * 60_000) }).where(eq(shapeConversations.id, convId));
      expect(await conversation()).toMatchObject({ specStatus: "pending", specQueued: true });

      orch.asks.set(specId, { id: specId, status: "running", queued: false });
      await vi.waitFor(async () => expect(await conversation()).toMatchObject({ specStatus: "pending", specQueued: false }), { timeout: 5_000 });
    } finally {
      orch.asks.set(specId, { id: specId, status: "done", answer: "## Fix\nSave the dates.", model: "m", usage: {} });
    }
    await vi.waitFor(async () => expect(await conversation()).toMatchObject({ specStatus: "done", spec: "## Fix\nSave the dates." }), { timeout: 5_000 });
    expect(await conversation()).not.toHaveProperty("specQueued");
  }, 20_000);

  it("does not count time in the queue against a question whose caller shows it", async () => {
    const orch = orchestrator();
    const now = Date.now.bind(Date);
    let skew = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + skew);
    const body = { question: "q", context: "", mode: "ask" as const };
    const queue = async (id: string) => {
      await vi.waitFor(() => expect(orch.asks.has(id)).toBe(true));
      orch.asks.set(id, { id, status: "running", queued: true });
    };
    try {
      // Five minutes pass at each look, past the six a question may take.
      let looks = 0;
      const shown = askOrchestrator(deps.cfg, body, {
        id: "shown",
        onQueued: () => {
          skew += 5 * 60_000;
          if (++looks === 3) orch.asks.set("shown", { id: "shown", status: "done", answer: "Here.", model: "m", usage: {} });
        },
      });
      await queue("shown");
      expect(await shown).toMatchObject({ ok: true, answer: "Here." });

      // A caller that shows nothing gives up in its usual time.
      const silent = askOrchestrator(deps.cfg, body, { id: "silent" });
      await queue("silent");
      await new Promise((r) => setTimeout(r, 100));
      skew += 7 * 60_000;
      expect(await silent).toMatchObject({ status: 504 });
    } finally {
      clock.mockRestore();
    }
  }, 20_000);

  it("says why when the orchestrator failed the ask, or has none by that id", async () => {
    const orch = orchestrator();
    const convId = await newConversation();
    await send(convId, "First question");
    const first = String(orch.submitted[0]!.id);
    orch.asks.set(first, { id: first, status: "failed", error: "The orchestrator restarted while answering. Ask again.", error_status: 503 });
    await settlePendingAnswers();
    let v = await view(convId);
    expect(v.messages[1]).toMatchObject({ status: "failed", error: "The orchestrator restarted while answering. Ask again." });

    // Try again: a new ask, so a late word on the old one cannot touch it.
    const retry = await app.inject({ method: "POST", url: `/api/shape/${convId}/messages/${v.messages[1].id}/retry`, headers: headers(jerryCookie), payload: {} });
    expect(retry.statusCode).toBe(202);
    while (pendingAnswers.size > 0) await Promise.all([...pendingAnswers]);
    const second = String(orch.submitted[1]!.id);
    expect(second).not.toBe(first);
    orch.asks.delete(second); // the orchestrator lost its ledger
    await settlePendingAnswers();
    v = await view(convId);
    expect(v.messages[1]).toMatchObject({ status: "failed", error: ASK_GONE });
  });

  it("does not call a question lost while it is still being handed over", async () => {
    const orch = orchestrator();
    const network = globalThis.fetch;
    let handOver!: () => void;
    const held = new Promise<void>((r) => (handOver = r));
    let arrived!: () => void;
    const submitting = new Promise<void>((r) => (arrived = r));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url) === `${ORCH}/asks`) {
          arrived();
          await held; // the orchestrator has not recorded the ask yet
        }
        return network(url, init);
      }),
    );
    const convId = await newConversation();
    const stop = startAnswerCollector(app, 5);
    try {
      const res = await app.inject({ method: "POST", url: `/api/shape/${convId}/messages`, headers: headers(jerryCookie), payload: { text: "Why do the dates reset?" } });
      expect(res.statusCode).toBe(202);
      await submitting;
      await new Promise((r) => setTimeout(r, 100)); // many collection rounds
      expect((await view(convId)).messages[1]).toMatchObject({ status: "pending", error: null });
    } finally {
      stop();
      handOver();
    }
    while (pendingAnswers.size > 0) await Promise.all([...pendingAnswers]);

    // Handed over: from here it is collected as usual.
    const askId = String(orch.submitted[0]!.id);
    orch.asks.set(askId, { id: askId, status: "done", answer: "The page never saves them.", model: "m", usage: { input_tokens: 1, output_tokens: 2 } });
    await settlePendingAnswers();
    expect((await view(convId)).messages[1]).toMatchObject({ status: "done", error: null });
  });

  it("answers while waiting when the orchestrator predates background asks", async () => {
    const calls = stubNetwork("Answered the old way.", {}, 0, true);
    const convId = await newConversation();
    await say(convId, { text: "Old orchestrator?" });
    const v = await view(convId);
    expect(v.messages[1]).toMatchObject({ status: "done" });
    expect(String(v.messages[1].bodyHtml)).toContain("Answered the old way.");
    expect(calls.map((c) => c.url)).toEqual(expect.arrayContaining([`${ORCH}/asks`, `${ORCH}/ask`]));
  });
});

describe("Shape about a new product", () => {
  it("runs with no repository, writes the requirement from scratch, and opens where the person picks", async () => {
    const d = deps.dbh.db;
    await d.update(repos).set({ factoryEnabled: true }).where(eq(repos.id, id.repo!));
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { newProduct: true } });
    expect(created.statusCode).toBe(200);
    const convId = (created.json() as { id: string }).id;
    const got = (await view(convId)) as { conversation: { scope: string; repo: string | null; repoId: string | null; homes: Array<{ fullName: string }> } };
    expect(got.conversation).toMatchObject({ scope: "new", repo: null, repoId: null });
    expect(got.conversation.homes.map((h) => h.fullName)).toContain("acme/app");
    const listed = (await app.inject({ method: "GET", url: "/api/shape", headers: { cookie: jerryCookie } })).json() as { conversations: Array<{ id: string; scope: string; repo: string | null }> };
    expect(listed.conversations.find((c) => c.id === convId)).toMatchObject({ scope: "new", repo: null });

    let calls = stubNetwork("A camera translator: point, read, translate.");
    await say(convId, { text: "A mobile app that translates Malayalam text from the camera" });
    const ask = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(ask.body).not.toHaveProperty("owner");
    expect(ask.body).not.toHaveProperty("repo");
    expect(ask.body).not.toHaveProperty("repos");
    expect(String(ask.body!.context)).toContain("A new product: there is no repository and no code yet.");
    expect(String(ask.body!.instructions)).toContain("organisation's tools");
    expect(String(ask.body!.instructions)).not.toContain("never reach the network");
    expect(String(ask.body!.instructions)).toContain("Write\n  the requirement");
    const flat = String(ask.body!.instructions).replace(/\s+/g, " ");
    expect(flat).toContain("Never tell them to paste files into another session");
    expect(flat).toContain("open-as-work");
    expect(flat).toContain("a reply in the chat (\"yes\", \"go ahead\") does nothing");
    expect(ask.body!.mcp_servers).toEqual([]); // the org's Compass → Tools servers ride along, none here

    calls = stubNetwork("## What should be built?\nA camera translator.");
    await writeSpec(convId);
    const specAsk = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(specAsk.body).not.toHaveProperty("repo");
    expect(String(specAsk.body!.context)).toContain("a new repository is needed");

    const nowhere = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers(jerryCookie), payload: { title: "Camera translator" } });
    expect(nowhere.statusCode).toBe(400);
    expect(nowhere.json().error).toMatch(/pick the repository/);
    calls = stubNetwork("");
    const opened = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers(jerryCookie), payload: { title: "Camera translator", repoId: id.repo } });
    expect(opened.statusCode).toBe(200);
    expect(calls.some((c) => c.url.endsWith("/repos/acme/app/issues"))).toBe(true);
    expect(((await view(convId)) as { conversation: { scope: string; repo: string } }).conversation).toMatchObject({ scope: "repo", repo: "acme/app" });
  });

  it("turns an idea started under a product into a new product, keeping the talk and dropping the session", async () => {
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } });
    const convId = (created.json() as { id: string }).id;
    let calls = stubNetwork("The leads page lives in app.", { session: "sess-code" });
    await say(convId, { text: "A translator app" });
    expect(calls.find((c) => c.url === `${ORCH}/asks`)!.body).toMatchObject({ owner: "acme", repo: "app" });

    const switched = await app.inject({ method: "POST", url: `/api/shape/${convId}/new-product`, headers: headers(jerryCookie), payload: {} });
    expect(switched.statusCode).toBe(200);
    calls = stubNetwork("From scratch, then.");
    await say(convId, { text: "This is independent of acme" });
    const ask = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(ask.body).not.toHaveProperty("session");
    expect(ask.body).not.toHaveProperty("repo");
    // Cold start: the earlier turns come along in the context.
    expect(String(ask.body!.context)).toContain("Person: A translator app");
    expect(((await view(convId)) as { messages: unknown[] }).messages).toHaveLength(4);

    expect((await app.inject({ method: "POST", url: `/api/shape/${convId}/new-product`, headers: headers(outsiderCookie), payload: {} })).statusCode).toBe(404);
  });
});

describe("Claude proposes a repository for a new product", () => {
  it("reads the proposal out of the answer, and only a valid one", async () => {
    const { splitMocks } = await import("../src/routes/shape.js");
    const got = splitMocks('Here is one.\n\n```create-repository\n{"name": "lens", "description": "Camera translator", "private": false, "project": "new"}\n```');
    expect(got.repoProposal).toEqual({ name: "lens", description: "Camera translator", private: false, project: "new" });
    expect(got.text).toContain("The proposed repository is below");
    expect(splitMocks("```create-repository\n{\"name\": \"has spaces\"}\n```").repoProposal).toBeNull();
    expect(splitMocks("```create-repository\nnot json\n```").repoProposal).toBeNull();
    const work = splitMocks('Ready.\n\n```open-as-work\n{"title": "Mirror: camera translator", "fast": false}\n```');
    expect(work.workProposal).toEqual({ title: "Mirror: camera translator", fast: false });
    expect(work.text).toContain("Ready to open as work");
    expect(splitMocks('```open-as-work\n{"title": ""}\n```').workProposal).toBeNull();
  });

  it("shows it on the answer, and moves the idea into the repository once made", async () => {
    const d = deps.dbh.db;
    await d.update(repos).set({ factoryEnabled: true }).where(eq(repos.id, id.repo!));
    const convId = ((await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { newProduct: true } })).json() as { id: string }).id;
    let calls = stubNetwork('Proposed.\n\n```create-repository\n{"name": "lens", "description": "Camera translator", "private": true, "project": "new"}\n```', { session: "s-new" });
    await say(convId, { text: "Create the repo for this" });
    expect(String(calls.find((c) => c.url === `${ORCH}/asks`)!.body!.instructions)).toContain("create-repository");
    const got = (await view(convId)) as { messages: Array<{ role: string; repoProposal: unknown }> };
    expect(got.messages.find((m) => m.role === "assistant")!.repoProposal).toMatchObject({ name: "lens", project: "new" });

    expect((await app.inject({ method: "POST", url: `/api/shape/${convId}/repo`, headers: headers(jerryCookie), payload: { repoId: "00000000-0000-0000-0000-000000000000" } })).statusCode).toBe(400);
    const moved = await app.inject({ method: "POST", url: `/api/shape/${convId}/repo`, headers: headers(jerryCookie), payload: { repoId: id.repo } });
    expect(moved.statusCode).toBe(200);
    expect(((await view(convId)) as { conversation: { scope: string; repo: string } }).conversation).toMatchObject({ scope: "repo", repo: "acme/app" });
    // The next answer starts fresh in the repository's checkout.
    calls = stubNetwork("Now in the repo.");
    await say(convId, { text: "What is in it?" });
    const next = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(next.body).toMatchObject({ owner: "acme", repo: "app" });
    expect(next.body).not.toHaveProperty("session");
    // Once it is work, it stays where it was filed.
    await d.update(shapeConversations).set({ issueUrl: "https://github.com/acme/app/issues/5" }).where(eq(shapeConversations.id, convId));
    expect((await app.inject({ method: "POST", url: `/api/shape/${convId}/repo`, headers: headers(jerryCookie), payload: { repoId: id.repo } })).statusCode).toBe(409);
  });

  it("lets an idea started under a product move into a new repository too", async () => {
    const convId = ((await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo } })).json() as { id: string }).id;
    const moved = await app.inject({ method: "POST", url: `/api/shape/${convId}/repo`, headers: headers(jerryCookie), payload: { repoId: id.repo } });
    expect(moved.statusCode).toBe(200);
  });

  it("does not resume a session that started on other instructions", async () => {
    const { resumableSession, storedSession } = await import("../src/routes/shape.js");
    expect(resumableSession(storedSession("abc"))).toBe("abc");
    expect(resumableSession("abc")).toBeNull(); // stored before versions were kept
    expect(resumableSession("0000000000:abc")).toBeNull(); // other instructions

    const d = deps.dbh.db;
    const convId = ((await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { newProduct: true } })).json() as { id: string }).id;
    await d.update(shapeConversations).set({ askSession: "old-session", askSessionAt: new Date() }).where(eq(shapeConversations.id, convId));
    const calls = stubNetwork("Fresh.", { session: "s2" });
    await say(convId, { text: "Hello again" });
    expect(calls.find((c) => c.url === `${ORCH}/asks`)!.body).not.toHaveProperty("session");
    const row = (await d.select().from(shapeConversations).where(eq(shapeConversations.id, convId)))[0]!;
    expect(row.askSession).toBe(storedSession("s2"));
  });
});


describe("Investigate: the same conversation, a different job", () => {
  it("is its own list, runs on its own instructions with the org's tools, and files a fix as work", async () => {
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo, kind: "investigate" } });
    expect(created.statusCode).toBe(200);
    const convId = (created.json() as { id: string }).id;
    expect(((await view(convId)) as { conversation: { kind: string; title: string } }).conversation).toMatchObject({ kind: "investigate", title: "New investigation" });

    // Separate lists: an investigation is not an idea, and the other way round.
    const ideas = (await app.inject({ method: "GET", url: "/api/shape", headers: { cookie: jerryCookie } })).json() as { conversations: Array<{ id: string }> };
    const investigations = (await app.inject({ method: "GET", url: "/api/shape?kind=investigate", headers: { cookie: jerryCookie } })).json() as { conversations: Array<{ id: string; kind: string }> };
    expect(ideas.conversations.some((c) => c.id === convId)).toBe(false);
    expect(investigations.conversations.find((c) => c.id === convId)).toMatchObject({ kind: "investigate" });

    let calls = stubNetwork("Two errors repeat since 17:30.", { session: "inv-1" });
    await say(convId, { text: "Leads say their replies vanished this afternoon" });
    const ask = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(ask.body).toMatchObject({ owner: "acme", repo: "app", mode: "investigate" });
    const flat = String(ask.body!.instructions).replace(/\\s+/g, " ");
    expect(flat).toContain("investigating a problem someone noticed in production");
    expect(flat).toContain("Log lines arrive MASKED");
    expect(flat).not.toContain("shape an idea"); // not the Shape rules
    expect(String(ask.body!.context)).toContain("This is an investigation");
    expect(ask.body).toHaveProperty("mcp_servers"); // the org's tools, where the log tool lives

    // Its session is not a Shape session: Shape instructions never resume it, and its own do.
    const { resumableSession, storedSession } = await import("../src/routes/shape.js");
    const row = (await deps.dbh.db.select().from(shapeConversations).where(eq(shapeConversations.id, convId)))[0]!;
    expect(row.askSession).toBe(storedSession("inv-1", "investigate"));
    expect(resumableSession(row.askSession, "investigate")).toBe("inv-1");
    expect(resumableSession(row.askSession, "shape")).toBeNull();

    // The requirement is written from the evidence, then filed under a title that says it is a fix.
    calls = stubNetwork("## Problem / need\\nReplies were dropped.");
    await writeSpec(convId);
    const specAsk = calls.find((c) => c.url === `${ORCH}/asks`)!;
    expect(String(specAsk.body!.instructions)).toContain("INVESTIGATION of a production problem");
    expect(specAsk.body!.mode).toBe("investigate");
    calls = stubNetwork("");
    const opened = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers(jerryCookie), payload: { title: "Fix: a lead's reply is lost" } });
    expect(opened.statusCode).toBe(200);
    const issue = calls.find((c) => c.url.endsWith("/repos/acme/app/issues"))!;
    expect(String(issue.body!.body)).toContain("investigated in Compass:");
    expect(String(issue.body!.body)).toContain(`/investigate/${convId}`);

    // Opening it again (the chat card and the sheet, or a double click) files nothing more.
    calls = stubNetwork("");
    const again = await app.inject({ method: "POST", url: `/api/shape/${convId}/work`, headers: headers(jerryCookie), payload: { title: "Fix: a lead's reply is lost", fast: true } });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatch(/already open as work/);
    expect(calls.some((c) => c.url.endsWith("/repos/acme/app/issues"))).toBe(false);
  });

  it("is about a running product, not a new one or an epic", async () => {
    const r = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { newProduct: true, kind: "investigate" } });
    expect(r.statusCode).toBe(400);
  });
});

describe("Investigate and project-scoped tools", () => {
  it("offers a project's log tool to that project's investigations only", async () => {
    const { estates, mcpServers, projects: projectsTable, repos: reposTable } = await import("@console/db");
    const d = deps.dbh.db;
    const estate = (await d.insert(estates).values({ orgId: id.org!, name: "scoped-tools", installationId: 91 }).returning())[0]!;
    const beacon = (await d.insert(projectsTable).values({ orgId: id.org!, name: "Beacon logs project" }).returning())[0]!;
    const lens = (await d.insert(projectsTable).values({ orgId: id.org!, name: "Lens logs project" }).returning())[0]!;
    const repoIn = async (name: string, projectId: string) =>
      (await d.insert(reposTable).values({ orgId: id.org!, estateId: estate.id, ghNodeId: `R-${name}`, fullName: `acme/${name}`, factoryEnabled: true, projectId }).returning())[0]!;
    const beaconRepo = await repoIn("beacon-svc", beacon.id);
    const lensRepo = await repoIn("lens-svc", lens.id);
    const server = (name: string, projectIds: string[]) => ({
      orgId: id.org!, name, label: name, url: `https://${name}.example.com/mcp`, projectIds,
      tools: [{ name: "search_logs", readOnly: true, allowed: true }],
    });
    await d.insert(mcpServers).values([server("beacon_logs", [beacon.id]), server("lens_logs", [lens.id]), server("shared_docs", [])] as never);

    const namesFor = async (repoId: string) => {
      const convId = ((await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId, kind: "investigate" } })).json() as { id: string }).id;
      const calls = stubNetwork("Looking.");
      await say(convId, { text: "Something broke" });
      return ((calls.find((c) => c.url === `${ORCH}/asks`)!.body!.mcp_servers as Array<{ name: string }>) ?? []).map((x) => x.name).sort();
    };
    expect(await namesFor(beaconRepo.id)).toEqual(["beacon_logs", "shared_docs"]);
    expect(await namesFor(lensRepo.id)).toEqual(["lens_logs", "shared_docs"]);
    // No project (a repository outside any): only what is for everyone.
    expect(await namesFor(id.repo!)).toEqual(["shared_docs"]);
  });
});

describe("Conversation names", () => {
  const askOf = (calls: Array<{ url: string; body: Record<string, unknown> | null }>) => calls.find((c) => c.url === `${ORCH}/asks`)!;

  it("names an investigation from Claude's first answer, keeps a person's rename, and lets a viewer only read", async () => {
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo, kind: "investigate" } });
    const convId = (created.json() as { id: string }).id;
    expect((await view(convId)).conversation.title).toBe("New investigation");

    // The first question stands in while Claude thinks; the ask is told to name it.
    let calls = stubNetwork("The appointment was booked before the lead said yes.\n\n<!-- title: Appointments booked before the lead agreed -->");
    const first = await app.inject({ method: "POST", url: `/api/shape/${convId}/messages`, headers: headers(jerryCookie), payload: { text: "Why was this lead booked at 5:30?\nThey asked for Saturday." } });
    expect(first.json()).toMatchObject({ conversation: { title: "Why was this lead booked at 5:30?" } });
    await settlePendingAnswers();
    expect(String(askOf(calls).body!.context)).toContain(NAME_IT);
    let shown = await view(convId);
    expect(shown.conversation.title).toBe("Appointments booked before the lead agreed");
    expect(shown.messages[1].body).toBe("The appointment was booked before the lead said yes.");
    expect(shown.messages[1].bodyHtml).not.toContain("title:");

    // Named: the next ask is not asked again, and a stray title line changes nothing.
    calls = stubNetwork("GoHighLevel refused the move.\n<!-- title: Something else -->");
    await say(convId, { text: "Why did the move fail?" });
    expect(String(askOf(calls).body!.context)).not.toContain(NAME_IT);
    shown = await view(convId);
    expect(shown.conversation.title).toBe("Appointments booked before the lead agreed");
    expect(shown.messages[3].body).toBe("GoHighLevel refused the move.");

    // A person's name stands.
    const renamed = await app.inject({ method: "PATCH", url: `/api/shape/${convId}`, headers: headers(otherCookie), payload: { title: "  GHL   booking before consent " } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toEqual({ title: "GHL booking before consent" });
    expect((await app.inject({ method: "PATCH", url: `/api/shape/${convId}`, headers: headers(jerryCookie), payload: { title: "   " } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: `/api/shape/${convId}`, headers: headers(viewerCookie), payload: { title: "Mine now" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PATCH", url: `/api/shape/${convId}`, headers: headers(outsiderCookie), payload: { title: "Mine now" } })).statusCode).toBe(404);
    expect((await view(convId)).conversation.title).toBe("GHL booking before consent");
  });

  it("does not let Claude overwrite a rename made while it was thinking", async () => {
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo, kind: "investigate" } });
    const convId = (created.json() as { id: string }).id;
    stubNetwork("Found it.\n<!-- title: Claude's name -->");
    await app.inject({ method: "POST", url: `/api/shape/${convId}/messages`, headers: headers(jerryCookie), payload: { text: "Calls at 3am" } });
    await app.inject({ method: "PATCH", url: `/api/shape/${convId}`, headers: headers(jerryCookie), payload: { title: "Night calls" } });
    await settlePendingAnswers();
    const shown = await view(convId);
    expect(shown.conversation.title).toBe("Night calls");
    expect(shown.messages[1].body).toBe("Found it.");
  });

  it("asks nothing of a conversation that starts with a name", async () => {
    const created = await app.inject({ method: "POST", url: "/api/shape", headers: headers(jerryCookie), payload: { repoId: id.repo, title: "Callback reminders" } });
    const convId = (created.json() as { id: string }).id;
    const calls = stubNetwork("Sure.\n<!-- title: Another name -->");
    await say(convId, { text: "Remind setters of callbacks" });
    expect(String(askOf(calls).body!.context)).not.toContain(NAME_IT);
    expect((await view(convId)).conversation.title).toBe("Callback reminders");
  });
});
