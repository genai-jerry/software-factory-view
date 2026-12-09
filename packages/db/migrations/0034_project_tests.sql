-- Compass Tests page: a conversation about one system test case (a `tests`
-- Shape conversation names its case), and the simulated runs a person started
-- from Compass for one case or a group of them. Console-native.
ALTER TABLE "shape_conversations" ADD COLUMN IF NOT EXISTS "case_issue_id" uuid REFERENCES "issues"("id") ON DELETE CASCADE;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sim_test_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
  "project_id" uuid REFERENCES "projects"("id") ON DELETE SET NULL,
  "user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "actor_login" text NOT NULL,
  "run_repo" text NOT NULL,
  "workflow" text NOT NULL,
  "report_artifact" text NOT NULL DEFAULT 'sim-scenarios-report',
  "scenarios" jsonb NOT NULL DEFAULT '[]',
  "dispatched_at" timestamptz NOT NULL DEFAULT now(),
  "gh_run_id" bigint,
  "run_url" text,
  "status" text NOT NULL DEFAULT 'dispatched',
  "conclusion" text,
  "results" jsonb,
  "result_error" text,
  "checked_at" timestamptz,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sim_test_runs_project" ON "sim_test_runs" ("org_id", "project_id", "dispatched_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sim_test_runs_gh_run" ON "sim_test_runs" ("run_repo", "gh_run_id") WHERE "gh_run_id" IS NOT NULL;
