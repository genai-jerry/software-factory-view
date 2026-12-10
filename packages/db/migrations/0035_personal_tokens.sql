-- Personal subscription tokens: every Compass user stores their own Claude
-- subscription token (`claude setup-token`), and agent work runs only on the
-- token of the person who started it. Console-native. Re-runnable.
CREATE TABLE IF NOT EXISTS "user_agent_tokens" (
  "user_id" uuid PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
  "encrypted_token" text NOT NULL,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "last_used_at" timestamptz
);
--> statement-breakpoint
-- Who started each background ask Compass hands the orchestrator, so the
-- orchestrator can fetch that person's token for it (GET /api/orchestrator/credential?ask=).
CREATE TABLE IF NOT EXISTS "ask_owners" (
  "ask_id" text PRIMARY KEY,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "org_id" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ask_owners_created" ON "ask_owners" ("created_at");
--> statement-breakpoint
-- Work the orchestrator could not start because its owner has no token (or it
-- has no owner in Compass). One row per issue; cleared when the token arrives.
CREATE TABLE IF NOT EXISTS "token_waits" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
  "repo" text NOT NULL,
  "issue_number" integer NOT NULL,
  "issue_id" uuid REFERENCES "issues"("id") ON DELETE SET NULL,
  "root_issue_id" uuid REFERENCES "issues"("id") ON DELETE SET NULL,
  "user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "first_seen_at" timestamptz NOT NULL DEFAULT now(),
  "last_seen_at" timestamptz NOT NULL DEFAULT now(),
  "notified_at" timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "token_waits_issue" ON "token_waits" ("repo", "issue_number");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "token_waits_user" ON "token_waits" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "token_waits_root" ON "token_waits" ("root_issue_id");
--> statement-breakpoint
-- Who opened a piece of work through Compass is the audit row `work.add`
-- (target `owner/repo#n`); the owner lookup reads it by target.
CREATE INDEX IF NOT EXISTS "audit_work_add_target" ON "audit_log" ("target", "at") WHERE "action" = 'work.add';
--> statement-breakpoint
-- The org's stored subscription token becomes the personal token of the person
-- who stored it (orchestrator_secrets.updated_by is their login), when they
-- have none yet. The ciphertext is copied as is: both are sealed with the same
-- CONSOLE_MASTER_KEY. The org row stays; Settings says it is no longer used.
INSERT INTO "user_agent_tokens" ("user_id", "encrypted_token", "updated_at")
SELECT DISTINCT ON (u."id") u."id", s."encrypted_value", s."updated_at"
FROM "orchestrator_secrets" s
JOIN "users" u ON lower(u."login") = lower(s."updated_by")
WHERE s."name" = 'CLAUDE_CODE_OAUTH_TOKEN'
ORDER BY u."id", s."updated_at" DESC
ON CONFLICT ("user_id") DO NOTHING;
