-- Compass → Environments: a conversation about a simulated run's failures (a
-- `sim-run` Shape conversation) keeps the run it is about and the context it
-- was opened with (the run summary, the failures grouped by cause, and log
-- lines), so every answer reads the same run. Console-native. Re-runnable.
ALTER TABLE "shape_conversations" ADD COLUMN IF NOT EXISTS "sim_run" jsonb;
