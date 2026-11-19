-- The source-access notice now says that CodePull opens pages by itself, and states UpCodes' own
-- position on automated access. Nothing touches the site until it has been read and accepted again.
UPDATE settings
   SET value_json = json_set(value_json, '$.acceptedTerms', json('false'))
 WHERE key = 'preferences' AND json_valid(value_json);
