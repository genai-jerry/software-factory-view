-- Shape and Investigate conversations are open to the whole team: anyone in
-- the organisation can read one, ask in it and open its work, which then runs
-- under the person who opened it. Each question keeps who asked it, so a
-- shared thread shows whose question each one was. Null for older messages
-- (the conversation's owner asked them). Console-native. Re-runnable.
ALTER TABLE "shape_messages" ADD COLUMN IF NOT EXISTS "author_user_id" uuid;
