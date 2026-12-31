import { AppAuth, loadConfig } from "@console/core";
import { auditLog, memberships, orgs, users } from "@console/db";
import { describe, expect, it } from "vitest";
import { processWebhook } from "../src/ingest.js";
import { fixtureDeliveries } from "./fixtures.js";
import { testDb } from "./helpers.js";

const cfg = loadConfig({ CONSOLE_MASTER_KEY: "" } as never);
const auth = new AppAuth({ apiUrl: "https://api.invalid", appId: "", privateKeyPem: "", oauthClientId: "", oauthClientSecret: "" });

describe("assigning an issue on GitHub", () => {
  it("offers to own it only when people assign themselves, and takes it back when they come off", async () => {
    const { db } = await testDb();
    for (const job of fixtureDeliveries()) await processWebhook(db, cfg, auth, job);
    const org = (await db.select().from(orgs).limit(1))[0]!;
    const alice = (await db.insert(users).values({ ghUserId: 901, login: "alice" }).returning())[0]!;
    await db.insert(memberships).values({ orgId: org.id, userId: alice.id, role: "member" });
    const send = (action: string, sender: string, assignee: string, at: string) =>
      processWebhook(db, cfg, auth, {
        deliveryGuid: `assign-${at}`,
        event: "issues",
        payload: {
          action,
          assignee: { login: assignee },
          sender: { login: sender },
          issue: {
            id: 90, node_id: "I_90", number: 90, title: "Fix the flaky test", state: "open", body: null, user: { login: "factory-app[bot]" },
            labels: [{ name: "factory:fast-track" }], created_at: "2026-12-30T09:00:00Z", updated_at: at, closed_at: null, html_url: "https://github.com/acme/insurance-app-base/issues/90",
          },
          repository: { node_id: "R_repo1", full_name: "acme/insurance-app-base", default_branch: "main", private: true },
          installation: { id: 777 },
        },
      });
    const rows = async () =>
      (await db.select().from(auditLog)).filter((r) => r.action.startsWith("work.")).map((r) => [r.action, r.target, r.actorUserId, r.at.toISOString()]);

    await send("assigned", "bob", "alice", "2026-12-30T10:00:00Z"); // somebody else's doing
    await send("assigned", "mallory", "mallory", "2026-12-30T10:01:00Z"); // not in Compass
    expect(await rows()).toEqual([]);
    await send("assigned", "Alice", "alice", "2026-12-30T10:02:00Z");
    await send("unassigned", "bob", "alice", "2026-12-30T10:03:00Z");
    expect(await rows()).toEqual([
      ["work.own", "acme/insurance-app-base#90", alice.id, "2026-12-30T10:02:00.000Z"],
      ["work.disown", "acme/insurance-app-base#90", alice.id, "2026-12-30T10:03:00.000Z"],
    ]);
  });
});
