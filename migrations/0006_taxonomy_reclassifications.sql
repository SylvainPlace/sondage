CREATE TABLE taxonomy_reclassification (
  id TEXT PRIMARY KEY,
  previous_category_id TEXT NOT NULL REFERENCES taxonomy_category(id) ON DELETE RESTRICT,
  new_category_id TEXT NOT NULL REFERENCES taxonomy_category(id) ON DELETE RESTRICT,
  actor_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'reversed')),
  affected_count INTEGER NOT NULL CHECK (affected_count >= 0),
  occurred_at TEXT NOT NULL,
  reversed_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
  reversed_at TEXT,
  reversal_reason TEXT
) STRICT;

CREATE TABLE taxonomy_reclassification_item (
  operation_id TEXT NOT NULL REFERENCES taxonomy_reclassification(id) ON DELETE RESTRICT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  field_name TEXT NOT NULL,
  previous_category_id TEXT NOT NULL REFERENCES taxonomy_category(id) ON DELETE RESTRICT,
  new_category_id TEXT NOT NULL REFERENCES taxonomy_category(id) ON DELETE RESTRICT,
  PRIMARY KEY (operation_id, entity_type, entity_id, field_name)
) WITHOUT ROWID, STRICT;

CREATE INDEX taxonomy_reclassification_status_idx
  ON taxonomy_reclassification(status, occurred_at DESC);
