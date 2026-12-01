-- CodePull now chooses Claude's settings for the user (1 December 2026). Stored preferences hold
-- every value, so an install that already exists would keep the earlier defaults for ever. This
-- moves it to the new ones once. A value the user changed by hand stays as it is.

-- Models. The app cannot tell a model it picked itself from one the user picked, so both go back to
-- automatic (an empty pick) once. Automatic follows the preferences shipped with the app.
UPDATE settings
   SET value_json = json_set(value_json, '$.model', '', '$.plannerModel', '')
 WHERE key = 'preferences' AND json_valid(value_json);

-- Step limits and the largest plan. A stored value that still equals the earlier default is taken
-- out, so the new default applies.
UPDATE settings
   SET value_json = json_remove(value_json, '$.budgets.requestIterations')
 WHERE key = 'preferences' AND json_valid(value_json)
   AND json_extract(value_json, '$.budgets.requestIterations') = 14;
UPDATE settings
   SET value_json = json_remove(value_json, '$.budgets.planIterations')
 WHERE key = 'preferences' AND json_valid(value_json)
   AND json_extract(value_json, '$.budgets.planIterations') = 24;
UPDATE settings
   SET value_json = json_remove(value_json, '$.budgets.maxPlanItems')
 WHERE key = 'preferences' AND json_valid(value_json)
   AND json_extract(value_json, '$.budgets.maxPlanItems') = 30;

-- Looking at the page is on by default now. It was off unless the user turned it on, so a stored
-- "off" is the earlier default, not a choice: it is taken out once. The user can turn it off again.
UPDATE settings
   SET value_json = json_remove(value_json, '$.visualFallback')
 WHERE key = 'preferences' AND json_valid(value_json)
   AND json_extract(value_json, '$.visualFallback') = 0;
