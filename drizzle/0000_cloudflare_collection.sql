PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS jlt_collections (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(id) BETWEEN 1 AND 128),
  bootstrap_complete INTEGER NOT NULL DEFAULT 0 CHECK(bootstrap_complete IN (0, 1)),
  generation INTEGER NOT NULL DEFAULT 1 CHECK(generation > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jlt_entities (
  collection_id TEXT NOT NULL REFERENCES jlt_collections(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK(entity_type IN ('metadata','settings','deck','note_type','note','card','activation','migration','media')),
  entity_id TEXT NOT NULL CHECK(length(entity_id) BETWEEN 1 AND 512),
  revision INTEGER NOT NULL CHECK(revision > 0),
  payload TEXT NOT NULL CHECK(json_valid(payload) AND json_type(payload) = 'object'),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(collection_id, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS jlt_review_events (
  collection_id TEXT NOT NULL REFERENCES jlt_collections(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL CHECK(length(event_id) BETWEEN 1 AND 512),
  card_id TEXT NOT NULL CHECK(length(card_id) BETWEEN 1 AND 512),
  reviewed_at TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(json_valid(payload) AND json_type(payload) = 'object'),
  created_at TEXT NOT NULL,
  PRIMARY KEY(collection_id, event_id)
);

CREATE INDEX IF NOT EXISTS jlt_review_events_card_time_idx
  ON jlt_review_events(collection_id, card_id, reviewed_at, event_id);

CREATE TABLE IF NOT EXISTS jlt_changes (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  collection_id TEXT NOT NULL REFERENCES jlt_collections(id) ON DELETE CASCADE,
  change_type TEXT NOT NULL CHECK(change_type IN ('entity', 'review')),
  entity_type TEXT,
  entity_id TEXT NOT NULL,
  revision INTEGER,
  payload TEXT NOT NULL CHECK(json_valid(payload) AND json_type(payload) = 'object'),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1)),
  created_at TEXT NOT NULL,
  CHECK((change_type = 'entity' AND entity_type IS NOT NULL AND revision IS NOT NULL)
     OR (change_type = 'review' AND entity_type IS NULL AND revision IS NULL))
);

CREATE INDEX IF NOT EXISTS jlt_changes_collection_sequence_idx
  ON jlt_changes(collection_id, sequence);

CREATE TABLE IF NOT EXISTS jlt_mutation_receipts (
  collection_id TEXT NOT NULL REFERENCES jlt_collections(id) ON DELETE CASCADE,
  mutation_id TEXT NOT NULL CHECK(length(mutation_id) BETWEEN 1 AND 512),
  device_id TEXT NOT NULL CHECK(length(device_id) BETWEEN 1 AND 128),
  result TEXT NOT NULL CHECK(json_valid(result) AND json_type(result) = 'object'),
  created_at TEXT NOT NULL,
  PRIMARY KEY(collection_id, mutation_id)
);

CREATE TABLE IF NOT EXISTS jlt_mutation_guards (
  id TEXT PRIMARY KEY NOT NULL,
  ok INTEGER NOT NULL CHECK(ok = 1)
);

CREATE TRIGGER IF NOT EXISTS jlt_review_events_no_update
BEFORE UPDATE ON jlt_review_events
BEGIN
  SELECT RAISE(ABORT, 'Review history is immutable');
END;

CREATE TRIGGER IF NOT EXISTS jlt_review_events_no_delete
BEFORE DELETE ON jlt_review_events
WHEN EXISTS (SELECT 1 FROM jlt_collections WHERE id = OLD.collection_id)
BEGIN
  SELECT RAISE(ABORT, 'Review history is immutable');
END;
