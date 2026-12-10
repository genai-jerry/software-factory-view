import { decryptSecret, encryptSecret, isAgentSecretName, type AgentSecretName } from "@console/core";
import { orchestratorSecrets } from "@console/db";
import { eq } from "drizzle-orm";
import type { AppDeps } from "./context.js";

export type RetainedAgentSecrets = {
  anthropicApiKey?: string;
  claudeCodeOauthToken?: string;
};

/**
 * Seal an agent token in orchestrator_secrets. The Software Factory
 * orchestrator reads this table; GitHub Actions cannot. Retention is skipped
 * (and reported) when CONSOLE_MASTER_KEY is unset.
 */
export async function retainOrchestratorSecret(
  deps: AppDeps,
  opts: { orgId: string; name: AgentSecretName; value: string; updatedBy: string },
): Promise<{ stored: boolean }> {
  const key = deps.cfg.CONSOLE_MASTER_KEY;
  if (!key) return { stored: false };
  const encryptedValue = encryptSecret(opts.value, key);
  const now = new Date();
  await deps.dbh.db
    .insert(orchestratorSecrets)
    .values({
      orgId: opts.orgId,
      name: opts.name,
      encryptedValue,
      updatedBy: opts.updatedBy,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [orchestratorSecrets.orgId, orchestratorSecrets.name],
      set: { encryptedValue, updatedBy: opts.updatedBy, updatedAt: now },
    });
  return { stored: true };
}

export async function listRetainedSecretMeta(
  deps: AppDeps,
  orgId: string,
): Promise<Array<{ name: string; updatedAt: string; updatedBy: string | null }>> {
  const rows = await deps.dbh.db.select().from(orchestratorSecrets).where(eq(orchestratorSecrets.orgId, orgId));
  return rows
    .filter((r) => isAgentSecretName(r.name))
    .map((r) => ({
      name: r.name,
      updatedAt: r.updatedAt.toISOString(),
      updatedBy: r.updatedBy,
    }));
}

/**
 * Decrypt the org's retained credentials. Claude runs no longer use them (each
 * person's own token does); the Models picker reads the API key from here.
 */
export async function readRetainedAgentSecrets(deps: AppDeps, orgId: string): Promise<RetainedAgentSecrets> {
  const key = deps.cfg.CONSOLE_MASTER_KEY;
  if (!key) return {};
  const rows = await deps.dbh.db.select().from(orchestratorSecrets).where(eq(orchestratorSecrets.orgId, orgId));
  const out: RetainedAgentSecrets = {};
  for (const row of rows) {
    if (row.name === "ANTHROPIC_API_KEY") out.anthropicApiKey = decryptSecret(row.encryptedValue, key);
    if (row.name === "CLAUDE_CODE_OAUTH_TOKEN") out.claudeCodeOauthToken = decryptSecret(row.encryptedValue, key);
  }
  return out;
}
