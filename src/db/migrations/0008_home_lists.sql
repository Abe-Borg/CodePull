-- The user can take a request or a pull off the home screen's recent lists. Nothing else changes:
-- the pull stays in the library, and the request keeps its plan, its pulls and its cost.
ALTER TABLE agent_runs ADD COLUMN dismissed_at TEXT;
ALTER TABLE pulls ADD COLUMN dismissed_at TEXT;

-- The source-access notice and the token limits are gone. Settings are read without those
-- keys already; this removes them from what is stored, so nothing suggests they still apply.
UPDATE settings
   SET value_json = json_remove(
         value_json,
         '$.acceptedTerms',
         '$.budgets.requestInputTokens',
         '$.budgets.requestOutputTokens',
         '$.budgets.planInputTokens',
         '$.budgets.planOutputTokens'
       )
 WHERE key = 'preferences' AND json_valid(value_json);
