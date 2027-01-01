-- The planner by project. Who belongs to a project (set in Settings by an
-- owner or admin), and which projects a planner item is in (one or more).
-- Console-native. Re-runnable.
CREATE TABLE IF NOT EXISTS "project_members" (
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "added_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("project_id", "user_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_members_user" ON "project_members" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "planner_item_projects" (
  "item_id" uuid NOT NULL REFERENCES "planner_items"("id") ON DELETE CASCADE,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  PRIMARY KEY ("item_id", "project_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "planner_item_projects_project" ON "planner_item_projects" ("project_id");
--> statement-breakpoint
-- Each item keeps the project it had. planner_items.project_id is not read or
-- written after this; the column stays so that the release can be rolled back.
INSERT INTO "planner_item_projects" ("item_id", "project_id")
SELECT "id", "project_id" FROM "planner_items" WHERE "project_id" IS NOT NULL
ON CONFLICT DO NOTHING;
