CREATE TABLE IF NOT EXISTS collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    color TEXT NOT NULL DEFAULT '#3d8bff',
    source_collection_id TEXT NOT NULL DEFAULT '',
    source_revision INTEGER NOT NULL DEFAULT 0,
    fork_mode TEXT NOT NULL DEFAULT 'copy',
    sync_enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('word', 'phrase', 'sentence')),
    text TEXT NOT NULL,
    lemma TEXT,
    text_hash TEXT NOT NULL DEFAULT '',
    translation TEXT,
    practice_count INTEGER NOT NULL DEFAULT 0,
    last_practiced_at TEXT,
    best_accuracy REAL,
    meta TEXT NOT NULL DEFAULT '{}',
    progress_updated_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_contents (
    collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    content_id INTEGER NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
    text_hash TEXT NOT NULL DEFAULT '',
    is_reference INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (collection_id, content_id)
);

CREATE TABLE IF NOT EXISTS content_cards (
    content_id INTEGER PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE,
    card_json TEXT NOT NULL DEFAULT '{}',
    due TEXT NOT NULL,
    state INTEGER NOT NULL,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    last_review TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL DEFAULT '',
    content_id INTEGER NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL,
    review_json TEXT NOT NULL DEFAULT '{}',
    reviewed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reference_baselines (
    collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    local_content_uid TEXT NOT NULL,
    source_content_uid TEXT NOT NULL,
    baseline_hash TEXT NOT NULL,
    PRIMARY KEY (collection_id, local_content_uid)
);

CREATE INDEX IF NOT EXISTS idx_reference_baselines_local_uid
    ON reference_baselines(local_content_uid);

CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_uid TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_tombstones (
    entity_type TEXT NOT NULL,
    entity_uid TEXT NOT NULL,
    payload TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    PRIMARY KEY (entity_type, entity_uid)
);

CREATE TABLE IF NOT EXISTS sync_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_contents_kind ON contents(kind);
CREATE INDEX IF NOT EXISTS idx_contents_lemma ON contents(lemma);
CREATE INDEX IF NOT EXISTS idx_contents_text_hash ON contents(text_hash);

CREATE INDEX IF NOT EXISTS idx_collection_contents_content
    ON collection_contents(content_id);
CREATE INDEX IF NOT EXISTS idx_collection_contents_text_hash
    ON collection_contents(text_hash);
CREATE INDEX IF NOT EXISTS idx_content_cards_due
    ON content_cards(due);
CREATE INDEX IF NOT EXISTS idx_reviews_content ON reviews(content_id);
CREATE INDEX IF NOT EXISTS idx_reviews_reviewed_at ON reviews(reviewed_at);
CREATE INDEX IF NOT EXISTS idx_outbox_entity ON outbox(entity_type, entity_uid);
