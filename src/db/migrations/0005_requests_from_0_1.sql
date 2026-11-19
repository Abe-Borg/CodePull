-- Requests recorded by 0.1.x. That version did not keep a request's words, kept its question as a
-- list of strings, and kept a transcript this version cannot continue. Close the ones left open.
-- The rows stay, for the usage totals. They are not listed as requests (RunStore.list).
UPDATE agent_runs
   SET status = 'cancelled', pending_question_json = NULL
 WHERE request_text IS NULL AND status IN ('running', 'awaiting_user');
