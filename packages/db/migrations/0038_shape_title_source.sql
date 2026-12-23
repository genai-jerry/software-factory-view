-- Where a Shape / Investigate conversation's title came from, so Claude can
-- name a conversation from its first answer without overwriting a name a
-- person gave it:
--   default     "New idea" / "New investigation": nothing has named it yet
--   first-line  the first line of the first question, shown while Claude thinks
--   claude      named by Claude from what it found
--   given       set at the start (a planner item, an epic, a test case, a sim run)
--   person      renamed by a person; never changed again by Claude
-- Existing untitled conversations are `default`, so their next answer names
-- them. Console-native. Re-runnable.
ALTER TABLE "shape_conversations" ADD COLUMN IF NOT EXISTS "title_source" text NOT NULL DEFAULT 'given';
--> statement-breakpoint
UPDATE "shape_conversations" SET "title_source" = 'default' WHERE "title" IN ('New idea', 'New investigation') AND "title_source" = 'given';
