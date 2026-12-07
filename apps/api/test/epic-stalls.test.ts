import { randomBytes } from "node:crypto";
import { CredentialStore, encryptSecret, loadConfig } from "@console/core";
import { comments, estates, issues, memberships, orgs, pullRequests, repos, sessions, users } from "@console/db";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppDeps } from "../src/context.js";
import { openQuestionsOf, repeatStopOf, REPEAT_STOP_MARK, type CommentFact } from "../src/stalls.js";

/**
 * What an epic is quietly stuck on (6 Dec 2026: beacon-api "Allow
 * disqualification when reviewing"). A task said "Waiting for the merge" for
 * hours while the factory had stopped re-running its release and its PR went
 * to staging, and the Dispatcher's questions on the epic showed nowhere
 * because the epic was never labelled blocked.
 */

const AGENT = "<!-- factory-agent -->";
const at = (min: number) => new Date(Date.UTC(2026, 11, 6, 8, min));
const agent = (min: number, body: string): CommentFact => ({ body: `${body}\n\n${AGENT}`, author: "factory[bot]", isAgent: true, at: at(min) });
const human = (min: number, body: string): CommentFact => ({ body, author: "jerry", isAgent: false, at: at(min) });

const DISPATCH_NOTE = "Released 2 tasks.\n\n**Questions for you:**\n1. Should the voice task wait for the API task?\n2. Is staging the right base for beacon-voice?";
const STOP = `**The factory stopped re-running the **release** here: its last 2 runs changed nothing.** Each one ended with the same state it started from.\n\n**You need to:** do what its last comment asks, then start it again from Compass.\n\n${REPEAT_STOP_MARK}`;

describe("openQuestionsOf", () => {
  it("reads the questions off the factory's newest comment", () => {
    expect(openQuestionsOf([human(0, "Go"), agent(5, DISPATCH_NOTE)])?.questions).toEqual([
      "Should the voice task wait for the API task?",
      "Is staging the right base for beacon-voice?",
    ]);
  });

  it("drops them once a person has answered", () => {
    expect(openQuestionsOf([agent(5, DISPATCH_NOTE), human(9, "1. yes 2. no")])).toBeNull();
  });

  it("does not count another bot as an answer, nor a run-started line as the factory's word", () => {
    const bot = { body: "deployed", author: "vercel[bot]", isAgent: false, at: at(7) };
    expect(openQuestionsOf([agent(5, DISPATCH_NOTE), bot, agent(8, "▶ Dispatcher started")])?.questions).toHaveLength(2);
  });

  it("is nothing when the newest factory comment asks nothing, or only has a stray question mark", () => {
    expect(openQuestionsOf([agent(5, DISPATCH_NOTE), agent(9, "All tasks released.")])).toBeNull();
    expect(openQuestionsOf([agent(5, "Why did this take two runs? The cache was cold.")])).toBeNull();
  });
});

describe("repeatStopOf", () => {
  it("names the role and what it last asked", () => {
    const stop = repeatStopOf([agent(1, "Cannot merge.\n\n**Questions for you:**\n1. Create factory/epic-1190 in beacon-voice?"), agent(3, STOP)]);
    expect(stop).toMatchObject({ kind: "repeat-stop", role: "release", questions: ["Create factory/epic-1190 in beacon-voice?"] });
  });

  it("is lifted by any later factory comment, and is nothing without the marker", () => {
    expect(repeatStopOf([agent(3, STOP), agent(9, "▶ Release Manager started")])).toBeNull();
    expect(repeatStopOf([agent(3, "Merged onto the epic branch.")])).toBeNull();
  });
});

const MASTER_KEY = randomBytes(32).toString("base64");
let app: Awaited<ReturnType<typeof buildApp>>;
const cookie = "console_session=sess-1";
const id: Record<string, string> = {};

beforeAll(async () => {
  const pg = new PGlite();
  const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/migrations");
  for (const file of (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort()) {
    for (const stmt of (await readFile(join(migrationsDir, file), "utf8")).split("--> statement-breakpoint")) {
      if (stmt.trim()) await pg.exec(stmt.trim());
    }
  }
  const db = drizzle(pg) as never;
  const cfg = loadConfig({ CONSOLE_MASTER_KEY: MASTER_KEY, GITHUB_APP_WEBHOOK_SECRET: "s", NODE_ENV: "test" } as never);
  const deps: AppDeps = {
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
  const alice = (await d.insert(users).values({ ghUserId: 1, login: "alice", encryptedOauthToken: encryptSecret("t", MASTER_KEY) }).returning())[0]!;
  const org = (await d.insert(orgs).values({ name: "acme" }).returning())[0]!;
  await d.insert(memberships).values({ orgId: org.id, userId: alice.id, role: "owner" });
  await d.insert(sessions).values({ id: "sess-1", userId: alice.id, expiresAt: new Date(Date.now() + 3600_000) });
  const estate = (await d.insert(estates).values({ orgId: org.id, name: "acme", installationId: 1 }).returning())[0]!;
  const mkRepo = async (name: string) =>
    (await d.insert(repos).values({ orgId: org.id, estateId: estate.id, ghNodeId: `R-${name}`, fullName: `acme/${name}` }).returning())[0]!;
  const api = await mkRepo("beacon-api");
  const voice = await mkRepo("beacon-voice");

  let n = 0;
  const mk = async (over: Partial<typeof issues.$inferInsert> & { title: string; number: number }) =>
    (
      await d
        .insert(issues)
        .values({
          orgId: org.id,
          repoId: api.id,
          ghNodeId: `I${++n}`,
          state: "open",
          kind: "task",
          ghUpdatedAt: at(0),
          ghCreatedAt: at(0),
          htmlUrl: `https://gh/${n}`,
          ...over,
        })
        .returning()
    )[0]!;
  let c = 0;
  const say = async (issueId: string, fact: CommentFact) =>
    d.insert(comments).values({
      orgId: org.id,
      issueId,
      ghNodeId: `C${++c}`,
      ghId: c,
      author: fact.author,
      body: fact.body,
      isAgent: fact.isAgent,
      htmlUrl: `https://gh/c/${c}`,
      ghCreatedAt: fact.at,
      ghUpdatedAt: fact.at,
    });
  let p = 0;
  const pr = async (repoId: string, issueNumber: number, baseRef: string, state = "open") =>
    d.insert(pullRequests).values({
      orgId: org.id,
      repoId,
      ghNodeId: `P${++p}`,
      number: 100 + p,
      title: `pr ${p}`,
      kind: "task",
      issueNumber,
      headRef: `factory/${issueNumber}-task`,
      baseRef,
      state,
      htmlUrl: `https://gh/pull/${p}`,
      ghUpdatedAt: at(0),
    });

  const epic = await mk({ title: "Allow disqualification when reviewing", number: 1190, kind: "epic", factoryState: "factory:design-approved", labels: ["factory:expedite"] });
  // In the epic's repo, merged onto the epic branch: the epic has one.
  const merged = await mk({ title: "task(1190): API accepts disqualify", number: 1191, factoryState: "factory:on-epic", parentIssueId: epic.id });
  await pr(api.id, 1191, "factory/epic-1190", "closed");
  // In beacon-voice, green, its PR to staging, and the release stopped.
  const stopped = await mk({ title: "task(1190): simulator — call scripts", number: 44, repoId: voice.id, factoryState: "factory:ready-to-ship", parentIssueId: epic.id });
  await pr(voice.id, 44, "staging");
  await say(stopped.id, agent(10, "No factory/epic-1190 branch here.\n\n**Questions for you:**\n1. Create the branch in beacon-voice?"));
  await say(stopped.id, agent(20, STOP));
  // Also in beacon-voice, green, PR to staging, no stop: off the epic branch.
  const offEpic = await mk({ title: "task(1190): voice prompt copy", number: 45, repoId: voice.id, factoryState: "factory:ready-to-ship", parentIssueId: epic.id });
  await pr(voice.id, 45, "staging");
  // Green and on the epic branch: the merge really is coming.
  const fine = await mk({ title: "task(1190): review page button", number: 1192, factoryState: "factory:ready-to-ship", parentIssueId: epic.id });
  await pr(api.id, 1192, "factory/epic-1190");
  // The Dispatcher's questions on the epic, with no blocked label.
  await say(epic.id, human(1, "Approved"));
  await say(epic.id, agent(5, DISPATCH_NOTE));

  Object.assign(id, { epic: epic.id, merged: merged.id, stopped: stopped.id, offEpic: offEpic.id, fine: fine.id });

  // A second epic whose questions were answered.
  const answered = await mk({ title: "Answered epic", number: 1300, kind: "epic", factoryState: "factory:design-approved" });
  await say(answered.id, agent(5, DISPATCH_NOTE));
  await say(answered.id, human(6, "1. yes 2. yes"));
  id.answered = answered.id;
});

const get = async (epicId: string) => (await app.inject({ method: "GET", url: `/api/epics/${epicId}`, headers: { cookie } })).json();

describe("GET /api/epics/:id — what the epic is stuck on", () => {
  it("shows the factory's unanswered questions on the epic, though it is not labelled blocked", async () => {
    const { epic } = await get(id.epic!);
    expect(epic.openQuestions.questions).toEqual(["Should the voice task wait for the API task?", "Is staging the right base for beacon-voice?"]);
    expect(epic.openQuestions.htmlUrl).toMatch(/^https:\/\/gh\/c\//);
    expect((await get(id.answered!)).epic.openQuestions).toBeNull();
  });

  it("says which tasks the factory will not move on, and why", async () => {
    const { tasks } = await get(id.epic!);
    const halt = (taskId: string) => tasks.find((t: { id: string }) => t.id === taskId).halt;
    expect(halt(id.stopped!)).toMatchObject({ kind: "repeat-stop", role: "release", questions: ["Create the branch in beacon-voice?"] });
    expect(halt(id.offEpic!)).toEqual({ kind: "off-epic", base: "staging", prUrl: expect.stringMatching(/^https:\/\/gh\/pull\//) });
    expect(halt(id.fine!)).toBeNull();
    expect(halt(id.merged!)).toBeNull();
  });

  it("names each task's repo, so a task in another repo can say so", async () => {
    const { tasks, repo } = await get(id.epic!);
    expect(repo.fullName).toBe("acme/beacon-api");
    expect(tasks.find((t: { id: string }) => t.id === id.stopped).repo).toBe("acme/beacon-voice");
  });
});
