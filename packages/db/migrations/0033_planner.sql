-- Compass planner (openspec 210-compass-planner, design "Data model"): an
-- organisation's planning list and each item's dated log. Console-native.
CREATE TABLE IF NOT EXISTS "planner_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
  "project_id" uuid REFERENCES "projects"("id") ON DELETE SET NULL,
  "area" text NOT NULL DEFAULT '',
  "title" text NOT NULL,
  "kind" text NOT NULL,
  "priority" text NOT NULL DEFAULT 'medium',
  "status" text NOT NULL DEFAULT 'new',
  "reported_by" text NOT NULL,
  "reported_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "reported_on" date NOT NULL,
  "sheet_number" text,
  "conversation_id" uuid REFERENCES "shape_conversations"("id") ON DELETE SET NULL,
  "conversation_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "issue_repo_id" uuid REFERENCES "repos"("id") ON DELETE SET NULL,
  "issue_number" integer,
  "issue_url" text,
  "issue_closed_seen_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "planner_items_org" ON "planner_items" ("org_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "planner_items_issue" ON "planner_items" ("issue_repo_id", "issue_number");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "planner_comments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL,
  "item_id" uuid NOT NULL REFERENCES "planner_items"("id") ON DELETE CASCADE,
  "entry" text NOT NULL,
  "author_kind" text NOT NULL,
  "author_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "author_name" text NOT NULL,
  "body" text NOT NULL,
  "from_status" text,
  "to_status" text,
  "ordinal" integer NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "planner_comments_item" ON "planner_comments" ("item_id", "created_at", "ordinal");
--> statement-breakpoint
-- The item a Shape or Investigate conversation was started from (design D7).
ALTER TABLE "shape_conversations" ADD COLUMN IF NOT EXISTS "planner_item_id" uuid REFERENCES "planner_items"("id") ON DELETE SET NULL;
