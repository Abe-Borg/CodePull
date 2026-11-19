ALTER TABLE pulls ADD COLUMN custom_scope_json TEXT;
ALTER TABLE pulls ADD COLUMN derived_from TEXT REFERENCES pulls(id);


ALTER TABLE pulls ADD COLUMN text_basis TEXT NOT NULL DEFAULT 'jurisdiction_adopted';
