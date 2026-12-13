CREATE TABLE idea_migration_batch (
  source_key TEXT PRIMARY KEY,
  report_json TEXT NOT NULL,
  imported_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
  imported_at TEXT NOT NULL
) STRICT;

CREATE TABLE idea_legacy_mapping (
  source_key TEXT NOT NULL REFERENCES idea_migration_batch(source_key) ON DELETE RESTRICT,
  legacy_idea_id TEXT NOT NULL,
  idea_id TEXT NOT NULL REFERENCES idea(id) ON DELETE CASCADE,
  PRIMARY KEY (source_key, legacy_idea_id),
  UNIQUE (source_key, idea_id)
) WITHOUT ROWID, STRICT;
