use std::collections::{HashMap, HashSet};
use std::time::Duration as StdDuration;

use rusqlite::{Connection, TransactionBehavior, params};
use uuid::Uuid;

use super::hash::text_hash;
use super::parse_json_list;
use super::types::{
    Chunk, ContentKind, ContentMeta, Unit, WordCollocation, WordExample, WordInflection,
};
use super::{Storage, StorageError, json_text};

const SCHEMA_SQL: &str = include_str!("schema.sql");

const LEGACY_TABLES: [&str; 6] = [
    "words",
    "sentences",
    "word_cards",
    "sentence_cards",
    "word_reviews",
    "sentence_reviews",
];

const KNOWN_TABLES: [&str; 12] = [
    "collections",
    "contents",
    "collection_contents",
    "content_cards",
    "reviews",
    "cards",
    "words",
    "sentences",
    "word_cards",
    "sentence_cards",
    "word_reviews",
    "sentence_reviews",
];

pub(super) fn initialize(storage: &Storage) -> Result<(), StorageError> {
    let mut connection = storage.connect()?;
    let migration_needed = needs_migration(&connection)?;
    if migration_needed {
        let database_path = storage.database_path();
        backup_database(&connection, &database_path)?;
    }
    connection.execute_batch("PRAGMA journal_mode=WAL;")?;

    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    ensure_collection_contents_columns(&transaction)?;
    transaction.execute_batch(SCHEMA_SQL)?;
    ensure_sync_columns(&transaction)?;
    ensure_reference_columns(&transaction)?;
    ensure_collection_sync_enabled(&transaction)?;
    ensure_progress_columns(&transaction)?;

    let collection_columns = table_columns(&transaction, "collections")?;
    if !collection_columns.iter().any(|column| column == "color") {
        transaction.execute_batch(
            "ALTER TABLE collections ADD COLUMN color TEXT NOT NULL DEFAULT '#3d8bff'",
        )?;
    }

    let content_columns = table_columns(&transaction, "contents")?;
    for column in ["voice", "speed"] {
        if content_columns.iter().any(|item| item == column) {
            transaction.execute_batch(&format!("ALTER TABLE contents DROP COLUMN {column}"))?;
        }
    }

    drop_legacy_triggers(&transaction)?;
    drop_obsolete_indexes(&transaction)?;
    migrate_content_collections(&transaction)?;
    migrate_embedded_cards(&transaction)?;
    merge_existing_cards(&transaction)?;
    migrate_legacy(&transaction)?;
    if migration_needed {
        backfill_progress_and_review_outbox(&transaction)?;
    }
    backfill_content_text_hash(&transaction)?;
    backfill_collection_content_text_hash(&transaction)?;
    transaction.commit()?;

    let _ = connection.execute_batch("PRAGMA optimize;");
    Ok(())
}

fn migration_backup_path(database_path: &std::path::Path) -> std::path::PathBuf {
    let file_name = database_path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("dianwo.db");
    database_path.with_file_name(format!("{file_name}.fbk"))
}

fn needs_migration(connection: &Connection) -> Result<bool, StorageError> {
    let mut has_known_table = false;
    for table in KNOWN_TABLES {
        if table_exists(connection, table)? {
            has_known_table = true;
            break;
        }
    }
    if !has_known_table {
        return Ok(false);
    }

    for table in LEGACY_TABLES {
        if table_exists(connection, table)? {
            return Ok(true);
        }
    }
    if table_exists(connection, "cards")? {
        return Ok(true);
    }
    for trigger in [
        "trg_collection_contents_sentence_insert",
        "trg_contents_sentence_hash_update",
    ] {
        if trigger_exists(connection, trigger)? {
            return Ok(true);
        }
    }
    for index in [
        "uq_contents_lexical_hash",
        "uq_contents_lexical_lemma",
        "uq_contents_word_hash",
        "uq_contents_word_lemma",
    ] {
        if index_exists(connection, index)? {
            return Ok(true);
        }
    }
    for table in [
        "collections",
        "contents",
        "collection_contents",
        "content_cards",
        "reviews",
    ] {
        if !table_exists(connection, table)? {
            return Ok(true);
        }
    }

    let collection_columns = table_columns(connection, "collections")?;
    if !collection_columns.iter().any(|column| column == "color")
        || !collection_columns.iter().any(|column| column == "uid")
    {
        return Ok(true);
    }

    let link_columns = table_columns(connection, "collection_contents")?;
    if !link_columns.iter().any(|column| column == "text_hash") {
        return Ok(true);
    }

    let content_columns = table_columns(connection, "contents")?;
    if !content_columns.iter().any(|column| column == "uid") {
        return Ok(true);
    }
    for column in [
        "collection_id",
        "card_json",
        "due",
        "state",
        "reps",
        "lapses",
        "last_review",
        "voice",
        "speed",
    ] {
        if content_columns.iter().any(|item| item == column) {
            return Ok(true);
        }
    }
    if !content_columns
        .iter()
        .any(|column| column == "progress_updated_at")
    {
        return Ok(true);
    }
    let review_columns = table_columns(connection, "reviews")?;
    if !review_columns.iter().any(|column| column == "uid") {
        return Ok(true);
    }

    let empty_hash_count: i64 = connection.query_row(
        "SELECT COUNT(*) FROM contents WHERE text_hash = ''",
        [],
        |row| row.get(0),
    )?;
    Ok(empty_hash_count > 0)
}

fn backup_database(
    connection: &Connection,
    database_path: &std::path::Path,
) -> Result<(), StorageError> {
    let backup_path = migration_backup_path(database_path);
    let temp_path = backup_path.with_file_name(format!(
        "{}.tmp",
        backup_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("dianwo.db.fbk")
    ));
    if temp_path.exists() {
        std::fs::remove_file(&temp_path)?;
    }

    {
        let mut destination = Connection::open(&temp_path)?;
        let backup = rusqlite::backup::Backup::new(connection, &mut destination)?;
        backup.run_to_completion(100, StdDuration::from_millis(0), None)?;
    }

    if backup_path.exists() {
        std::fs::remove_file(&backup_path)?;
    }
    std::fs::rename(&temp_path, &backup_path)?;
    Ok(())
}

fn ensure_collection_contents_columns(connection: &Connection) -> Result<(), StorageError> {
    if !table_exists(connection, "collection_contents")? {
        return Ok(());
    }
    let columns = table_columns(connection, "collection_contents")?;
    if !columns.iter().any(|column| column == "text_hash") {
        connection.execute_batch(
            "ALTER TABLE collection_contents ADD COLUMN text_hash TEXT NOT NULL DEFAULT ''",
        )?;
    }
    Ok(())
}

fn ensure_sync_columns(connection: &Connection) -> Result<(), StorageError> {
    for table in ["collections", "contents"] {
        let columns = table_columns(connection, table)?;
        if !columns.iter().any(|column| column == "uid") {
            connection.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN uid TEXT NOT NULL DEFAULT ''"
            ))?;
        }
        let ids: Vec<i64> = {
            let sql = format!("SELECT id FROM {table} WHERE uid IS NULL OR uid = ''");
            let mut statement = connection.prepare(&sql)?;
            let rows = statement.query_map([], |row| row.get::<_, i64>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        for id in ids {
            let uid = Uuid::new_v4().to_string();
            let updated_at: Option<String> = connection
                .query_row(
                    &format!("SELECT updated_at FROM {table} WHERE id = ?"),
                    params![id],
                    |row| row.get(0),
                )
                .ok();
            connection.execute(
                &format!("UPDATE {table} SET uid = ? WHERE id = ?"),
                params![&uid, id],
            )?;
            let entity_type = if table == "collections" {
                "collection"
            } else {
                "content"
            };
            let now = updated_at.unwrap_or_else(crate::util::now_iso);
            connection.execute(
                "INSERT INTO outbox (entity_type, entity_uid, created_at) VALUES (?, ?, ?)",
                params![entity_type, &uid, now],
            )?;
        }
        connection.execute_batch(&format!(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_{table}_uid ON {table}(uid) WHERE uid <> '';"
        ))?;
    }
    Ok(())
}

fn ensure_reference_columns(connection: &Connection) -> Result<(), StorageError> {
    let collection_columns = table_columns(connection, "collections")?;
    if !collection_columns
        .iter()
        .any(|column| column == "source_collection_id")
    {
        connection.execute_batch(
            "ALTER TABLE collections ADD COLUMN source_collection_id TEXT NOT NULL DEFAULT ''",
        )?;
    }
    if !collection_columns
        .iter()
        .any(|column| column == "source_revision")
    {
        connection.execute_batch(
            "ALTER TABLE collections ADD COLUMN source_revision INTEGER NOT NULL DEFAULT 0",
        )?;
    }
    if !collection_columns
        .iter()
        .any(|column| column == "fork_mode")
    {
        connection.execute_batch(
            "ALTER TABLE collections ADD COLUMN fork_mode TEXT NOT NULL DEFAULT 'copy'",
        )?;
    }
    connection.execute(
        "UPDATE collections SET fork_mode = 'snapshot' \
         WHERE source_collection_id <> '' AND fork_mode = 'copy'",
        [],
    )?;
    let link_columns = table_columns(connection, "collection_contents")?;
    if !link_columns.iter().any(|column| column == "is_reference") {
        connection.execute_batch(
            "ALTER TABLE collection_contents ADD COLUMN is_reference INTEGER NOT NULL DEFAULT 0",
        )?;
    }
    Ok(())
}

fn ensure_collection_sync_enabled(connection: &Connection) -> Result<(), StorageError> {
    let collection_columns = table_columns(connection, "collections")?;
    if !collection_columns
        .iter()
        .any(|column| column == "sync_enabled")
    {
        connection.execute_batch(
            "ALTER TABLE collections ADD COLUMN sync_enabled INTEGER NOT NULL DEFAULT 1",
        )?;
    }
    Ok(())
}

fn ensure_progress_columns(connection: &Connection) -> Result<(), StorageError> {
    let content_columns = table_columns(connection, "contents")?;
    let progress_column_missing = !content_columns
        .iter()
        .any(|column| column == "progress_updated_at");
    if progress_column_missing {
        connection.execute_batch(
            "ALTER TABLE contents ADD COLUMN progress_updated_at TEXT NOT NULL DEFAULT ''",
        )?;
    }
    let review_columns = table_columns(connection, "reviews")?;
    let review_uid_column_missing = !review_columns.iter().any(|column| column == "uid");
    if review_uid_column_missing {
        connection.execute_batch("ALTER TABLE reviews ADD COLUMN uid TEXT NOT NULL DEFAULT ''")?;
    }
    let missing_review_uids: Vec<i64> = {
        let mut statement =
            connection.prepare("SELECT id FROM reviews WHERE uid IS NULL OR uid = ''")?;
        let rows = statement.query_map([], |row| row.get::<_, i64>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let backfill_reviews = review_uid_column_missing || !missing_review_uids.is_empty();
    for review_id in missing_review_uids {
        connection.execute(
            "UPDATE reviews SET uid = ? WHERE id = ?",
            params![Uuid::new_v4().to_string(), review_id],
        )?;
    }
    connection.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_reviews_uid ON reviews(uid) WHERE uid <> '';",
    )?;
    if progress_column_missing || backfill_reviews {
        backfill_progress_and_review_outbox(connection)?;
    }
    Ok(())
}

fn backfill_progress_and_review_outbox(connection: &Connection) -> Result<(), StorageError> {
    connection.execute_batch(
        "UPDATE reviews SET uid = lower(hex(randomblob(16))) WHERE uid IS NULL OR uid = ''",
    )?;
    connection.execute_batch(
        "UPDATE contents SET progress_updated_at = COALESCE(
            (SELECT updated_at FROM content_cards WHERE content_id = contents.id),
            updated_at
        ) WHERE progress_updated_at = ''",
    )?;
    connection.execute_batch(
        "INSERT INTO outbox (entity_type, entity_uid, created_at)
         SELECT 'progress', uid, progress_updated_at
         FROM contents
         WHERE uid <> '' AND progress_updated_at <> ''
           AND (
             practice_count > 0
             OR EXISTS (SELECT 1 FROM content_cards WHERE content_id = contents.id)
             OR EXISTS (SELECT 1 FROM reviews WHERE content_id = contents.id)
           )
           AND NOT EXISTS (
             SELECT 1 FROM outbox WHERE entity_type = 'progress' AND entity_uid = contents.uid
           )",
    )?;
    connection.execute_batch(
        "INSERT INTO outbox (entity_type, entity_uid, created_at)
         SELECT 'review', uid, reviewed_at
         FROM reviews
         WHERE uid <> ''
           AND NOT EXISTS (
             SELECT 1 FROM outbox WHERE entity_type = 'review' AND entity_uid = reviews.uid
           )",
    )?;
    Ok(())
}

fn drop_legacy_triggers(connection: &Connection) -> Result<(), StorageError> {
    connection.execute_batch(
        "DROP TRIGGER IF EXISTS trg_collection_contents_sentence_insert;
         DROP TRIGGER IF EXISTS trg_contents_sentence_hash_update;",
    )?;
    Ok(())
}

fn drop_obsolete_indexes(connection: &Connection) -> Result<(), StorageError> {
    connection.execute_batch(
        "DROP INDEX IF EXISTS uq_contents_lexical_hash;
         DROP INDEX IF EXISTS uq_contents_lexical_lemma;
         DROP INDEX IF EXISTS uq_contents_word_hash;
         DROP INDEX IF EXISTS uq_contents_word_lemma;",
    )?;
    Ok(())
}

fn migrate_content_collections(connection: &Connection) -> Result<(), StorageError> {
    if !table_exists(connection, "contents")? {
        return Ok(());
    }
    let columns = table_columns(connection, "contents")?;
    if !columns.iter().any(|column| column == "collection_id") {
        return Ok(());
    }
    connection.execute_batch(
        r#"
        DROP INDEX IF EXISTS idx_contents_collection;
        DROP INDEX IF EXISTS uq_contents_sentence_hash;
        INSERT OR IGNORE INTO collection_contents (collection_id, content_id, text_hash, created_at)
        SELECT collection_id, id, text_hash, updated_at
        FROM contents
        WHERE collection_id IS NOT NULL;
        ALTER TABLE contents DROP COLUMN collection_id;
        "#,
    )?;
    Ok(())
}

fn migrate_embedded_cards(connection: &Connection) -> Result<(), StorageError> {
    if !table_exists(connection, "contents")? {
        return Ok(());
    }
    let columns = table_columns(connection, "contents")?;
    let embedded_columns = ["card_json", "due", "state", "reps", "lapses", "last_review"];
    if !embedded_columns
        .iter()
        .any(|column| columns.iter().any(|item| item == column))
    {
        return Ok(());
    }
    let card_json = column_or(&columns, "card_json", "'{}'");
    let due = column_or(&columns, "due", "NULL");
    let state = column_or(&columns, "state", "NULL");
    let reps = column_or(&columns, "reps", "0");
    let lapses = column_or(&columns, "lapses", "0");
    let last_review = column_or(&columns, "last_review", "NULL");
    connection.execute_batch(&format!(
        r#"
        INSERT OR REPLACE INTO content_cards (
            content_id, card_json, due, state, reps, lapses, last_review,
            created_at, updated_at
        )
        SELECT id, {card_json}, {due}, {state}, {reps}, {lapses}, {last_review},
               updated_at, updated_at
        FROM contents
        WHERE {due} IS NOT NULL;
        DROP INDEX IF EXISTS idx_contents_due;
        "#
    ))?;
    for column in embedded_columns {
        if columns.iter().any(|item| item == column) {
            connection.execute_batch(&format!("ALTER TABLE contents DROP COLUMN {column}"))?;
        }
    }
    Ok(())
}

fn merge_existing_cards(connection: &Connection) -> Result<(), StorageError> {
    if !table_exists(connection, "cards")? {
        return Ok(());
    }
    connection.execute_batch(
        r#"
        INSERT OR REPLACE INTO content_cards (
            content_id, card_json, due, state, reps, lapses, last_review,
            created_at, updated_at
        )
        SELECT content_id, card_json, due, state, reps, lapses, last_review,
               created_at, updated_at
        FROM cards;
        DROP TABLE cards;
        "#,
    )?;
    Ok(())
}

pub(super) fn table_columns(
    connection: &Connection,
    table: &str,
) -> Result<Vec<String>, StorageError> {
    let mut statement = connection.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = statement.query_map([], |row| row.get::<_, String>("name"))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn table_exists(connection: &Connection, table: &str) -> Result<bool, StorageError> {
    let count: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
        [table],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

fn db_object_exists(
    connection: &Connection,
    object_type: &str,
    name: &str,
) -> Result<bool, StorageError> {
    let count: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = ? AND name = ?",
        (object_type, name),
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

fn trigger_exists(connection: &Connection, name: &str) -> Result<bool, StorageError> {
    db_object_exists(connection, "trigger", name)
}

fn index_exists(connection: &Connection, name: &str) -> Result<bool, StorageError> {
    db_object_exists(connection, "index", name)
}

fn trim_option(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn select_expr(columns: &[String], name: &str, fallback: &str) -> String {
    if columns.iter().any(|column| column == name) {
        format!("{name} AS {name}")
    } else {
        format!("{fallback} AS {name}")
    }
}

fn column_or(columns: &[String], name: &str, fallback: &str) -> String {
    if columns.iter().any(|column| column == name) {
        name.to_string()
    } else {
        fallback.to_string()
    }
}

fn migrate_legacy(connection: &Connection) -> Result<(), StorageError> {
    let has_legacy = LEGACY_TABLES
        .iter()
        .map(|table| table_exists(connection, table))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .any(|exists| exists);
    if !has_legacy {
        return Ok(());
    }

    let collection_ids = {
        let mut statement = connection.prepare("SELECT id FROM collections")?;
        let rows = statement.query_map([], |row| row.get::<_, i64>(0))?;
        rows.collect::<Result<HashSet<_>, _>>()?
    };

    let mut word_map = HashMap::new();
    let mut sentence_map = HashMap::new();
    migrate_words(connection, &collection_ids, &mut word_map)?;
    migrate_sentences(connection, &collection_ids, &mut sentence_map)?;
    migrate_cards(connection, "word_cards", "word_id", &word_map)?;
    migrate_cards(connection, "sentence_cards", "sentence_id", &sentence_map)?;
    migrate_reviews(connection, "word_reviews", "word_id", &word_map)?;
    migrate_reviews(connection, "sentence_reviews", "sentence_id", &sentence_map)?;

    connection.execute_batch(
        r#"
        DROP TABLE IF EXISTS word_reviews;
        DROP TABLE IF EXISTS sentence_reviews;
        DROP TABLE IF EXISTS word_cards;
        DROP TABLE IF EXISTS sentence_cards;
        DROP TABLE IF EXISTS word_occurrences;
        DROP TABLE IF EXISTS words;
        DROP TABLE IF EXISTS sentences;
        "#,
    )?;
    Ok(())
}

struct OldWord {
    id: i64,
    lemma: Option<String>,
    display: Option<String>,
    text_hash: Option<String>,
    upos: Option<String>,
    phonetic: Option<String>,
    meaning: Option<String>,
    inflections_json: Option<String>,
    collocations_json: Option<String>,
    examples_json: Option<String>,
    generated_at: Option<String>,
    collection_id: Option<i64>,
    kind: Option<String>,
    language: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

fn migrate_words(
    connection: &Connection,
    collection_ids: &HashSet<i64>,
    mapping: &mut HashMap<i64, i64>,
) -> Result<(), StorageError> {
    if !table_exists(connection, "words")? {
        return Ok(());
    }
    let columns = table_columns(connection, "words")?;
    let sql = format!(
        "SELECT {} FROM words ORDER BY id ASC",
        [
            select_expr(&columns, "id", "0"),
            select_expr(&columns, "lemma", "''"),
            select_expr(&columns, "display", "''"),
            select_expr(&columns, "text_hash", "''"),
            select_expr(&columns, "upos", "NULL"),
            select_expr(&columns, "phonetic", "NULL"),
            select_expr(&columns, "meaning", "NULL"),
            select_expr(&columns, "inflections_json", "'[]'"),
            select_expr(&columns, "collocations_json", "'[]'"),
            select_expr(&columns, "examples_json", "'[]'"),
            select_expr(&columns, "generated_at", "NULL"),
            select_expr(&columns, "collection_id", "NULL"),
            select_expr(&columns, "kind", "'word'"),
            select_expr(&columns, "language", "'en'"),
            select_expr(&columns, "created_at", "''"),
            select_expr(&columns, "updated_at", "''"),
        ]
        .join(", ")
    );
    let rows = {
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map([], |row| {
            Ok(OldWord {
                id: row.get("id")?,
                lemma: row.get("lemma")?,
                display: row.get("display")?,
                text_hash: row.get("text_hash")?,
                upos: row.get("upos")?,
                phonetic: row.get("phonetic")?,
                meaning: row.get("meaning")?,
                inflections_json: row.get("inflections_json")?,
                collocations_json: row.get("collocations_json")?,
                examples_json: row.get("examples_json")?,
                generated_at: row.get("generated_at")?,
                collection_id: row.get("collection_id")?,
                kind: row.get("kind")?,
                language: row.get("language")?,
                created_at: row.get("created_at")?,
                updated_at: row.get("updated_at")?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    for old in rows {
        let display = old
            .display
            .as_deref()
            .map(str::trim)
            .unwrap_or_default()
            .to_string();
        if display.is_empty() {
            continue;
        }
        let kind = match old.kind.as_deref() {
            Some("phrase") => ContentKind::Phrase,
            _ => ContentKind::Word,
        };
        let meta = ContentMeta {
            language: trim_option(old.language).or_else(|| Some("en".to_string())),
            phonetic: trim_option(old.phonetic),
            upos: trim_option(old.upos),
            generated_at: trim_option(old.generated_at),
            inflections: parse_json_list::<WordInflection>(
                old.inflections_json.as_deref().unwrap_or("[]"),
            ),
            collocations: parse_json_list::<WordCollocation>(
                old.collocations_json.as_deref().unwrap_or("[]"),
            ),
            examples: parse_json_list::<WordExample>(old.examples_json.as_deref().unwrap_or("[]")),
            ..Default::default()
        };
        let lemma = trim_option(old.lemma).unwrap_or_else(|| display.to_lowercase());
        let hash = trim_option(old.text_hash).unwrap_or_else(|| text_hash(&display));
        let translation = trim_option(old.meaning);
        let collection_id = old.collection_id.filter(|id| collection_ids.contains(id));
        let meta_json = json_text(&meta)?;
        let created_at = old.created_at.unwrap_or_default();
        let updated_at = old.updated_at.unwrap_or_default();
        let uid = Uuid::new_v4().to_string();
        connection.execute(
            r#"
            INSERT INTO contents (
                uid, kind, text, lemma, text_hash, translation,
                practice_count, last_practiced_at, best_accuracy, meta, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?)
            "#,
            params![
                &uid,
                kind.as_str(),
                &display,
                &lemma,
                &hash,
                &translation,
                &meta_json,
                &created_at,
                &updated_at,
            ],
        )?;
        let new_id = connection.last_insert_rowid();
        connection.execute(
            "INSERT INTO outbox (entity_type, entity_uid, created_at) VALUES ('content', ?, ?)",
            params![&uid, &updated_at],
        )?;
        if let Some(collection_id) = collection_id {
            connection.execute(
                "INSERT OR IGNORE INTO collection_contents \
                 (collection_id, content_id, text_hash, created_at) VALUES (?, ?, ?, ?)",
                params![collection_id, new_id, &hash, &created_at],
            )?;
        }
        mapping.insert(old.id, new_id);
    }
    Ok(())
}

struct OldSentence {
    id: i64,
    text: Option<String>,
    translation: Option<String>,
    collection_id: Option<i64>,
    chunks_json: Option<String>,
    units_json: Option<String>,
    practice_count: Option<i64>,
    last_practiced_at: Option<String>,
    best_accuracy: Option<f64>,
    text_hash: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

fn migrate_sentences(
    connection: &Connection,
    collection_ids: &HashSet<i64>,
    mapping: &mut HashMap<i64, i64>,
) -> Result<(), StorageError> {
    if !table_exists(connection, "sentences")? {
        return Ok(());
    }
    let columns = table_columns(connection, "sentences")?;
    let sql = format!(
        "SELECT {} FROM sentences ORDER BY id ASC",
        [
            select_expr(&columns, "id", "0"),
            select_expr(&columns, "text", "''"),
            select_expr(&columns, "translation", "NULL"),
            select_expr(&columns, "collection_id", "NULL"),
            select_expr(&columns, "chunks_json", "'[]'"),
            select_expr(&columns, "units_json", "'[]'"),
            select_expr(&columns, "practice_count", "0"),
            select_expr(&columns, "last_practiced_at", "NULL"),
            select_expr(&columns, "best_accuracy", "NULL"),
            select_expr(&columns, "text_hash", "''"),
            select_expr(&columns, "created_at", "''"),
            select_expr(&columns, "updated_at", "''"),
        ]
        .join(", ")
    );
    let rows = {
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map([], |row| {
            Ok(OldSentence {
                id: row.get("id")?,
                text: row.get("text")?,
                translation: row.get("translation")?,
                collection_id: row.get("collection_id")?,
                chunks_json: row.get("chunks_json")?,
                units_json: row.get("units_json")?,
                practice_count: row.get("practice_count")?,
                last_practiced_at: row.get("last_practiced_at")?,
                best_accuracy: row.get("best_accuracy")?,
                text_hash: row.get("text_hash")?,
                created_at: row.get("created_at")?,
                updated_at: row.get("updated_at")?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    for old in rows {
        let text = old
            .text
            .as_deref()
            .map(str::trim)
            .unwrap_or_default()
            .to_string();
        if text.is_empty() {
            continue;
        }
        let meta = ContentMeta {
            chunks: parse_json_list::<Chunk>(old.chunks_json.as_deref().unwrap_or("[]")),
            units: parse_json_list::<Unit>(old.units_json.as_deref().unwrap_or("[]")),
            ..Default::default()
        };
        let hash = trim_option(old.text_hash).unwrap_or_else(|| text_hash(&text));
        let translation = trim_option(old.translation);
        let collection_id = old.collection_id.filter(|id| collection_ids.contains(id));
        if let Some(collection_id) = collection_id {
            let duplicate: Option<i64> = connection
                .query_row(
                    "SELECT cc.content_id FROM collection_contents cc \
                     JOIN contents c ON c.id = cc.content_id \
                     WHERE c.kind = 'sentence' AND cc.collection_id = ? AND cc.text_hash = ? \
                     LIMIT 1",
                    (collection_id, &hash),
                    |row| row.get(0),
                )
                .ok();
            if duplicate.is_some() {
                return Err(StorageError::DuplicateInCollection {
                    kind: "sentence".to_string(),
                    text: text.clone(),
                });
            }
        }
        let meta_json = json_text(&meta)?;
        let created_at = old.created_at.unwrap_or_default();
        let updated_at = old.updated_at.unwrap_or_default();
        let uid = Uuid::new_v4().to_string();
        connection.execute(
            r#"
            INSERT INTO contents (
                uid, kind, text, lemma, text_hash, translation,
                practice_count, last_practiced_at, best_accuracy, meta, created_at, updated_at
            ) VALUES (?, 'sentence', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
            params![
                &uid,
                &text,
                &hash,
                &translation,
                old.practice_count.unwrap_or(0),
                &old.last_practiced_at,
                old.best_accuracy,
                &meta_json,
                &created_at,
                &updated_at,
            ],
        )?;
        let new_id = connection.last_insert_rowid();
        connection.execute(
            "INSERT INTO outbox (entity_type, entity_uid, created_at) VALUES ('content', ?, ?)",
            params![&uid, &updated_at],
        )?;
        if let Some(collection_id) = collection_id {
            connection.execute(
                "INSERT OR IGNORE INTO collection_contents \
                 (collection_id, content_id, text_hash, created_at) VALUES (?, ?, ?, ?)",
                params![collection_id, new_id, &hash, &created_at],
            )?;
        }
        mapping.insert(old.id, new_id);
    }
    Ok(())
}

struct OldCard {
    item_id: Option<i64>,
    card_json: Option<String>,
    due: Option<String>,
    state: Option<i64>,
    reps: Option<i64>,
    lapses: Option<i64>,
    last_review: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

fn migrate_cards(
    connection: &Connection,
    source_table: &str,
    id_column: &str,
    mapping: &HashMap<i64, i64>,
) -> Result<(), StorageError> {
    if !table_exists(connection, source_table)? {
        return Ok(());
    }
    let columns = table_columns(connection, source_table)?;
    let sql = format!(
        "SELECT {} FROM {source_table} ORDER BY {id_column} ASC",
        [
            select_expr(&columns, id_column, "NULL"),
            select_expr(&columns, "card_json", "'{}'"),
            select_expr(&columns, "due", "''"),
            select_expr(&columns, "state", "1"),
            select_expr(&columns, "reps", "0"),
            select_expr(&columns, "lapses", "0"),
            select_expr(&columns, "last_review", "NULL"),
            select_expr(&columns, "created_at", "''"),
            select_expr(&columns, "updated_at", "''"),
        ]
        .join(", ")
    );
    let rows = {
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map([], |row| {
            Ok(OldCard {
                item_id: row.get(id_column)?,
                card_json: row.get("card_json")?,
                due: row.get("due")?,
                state: row.get("state")?,
                reps: row.get("reps")?,
                lapses: row.get("lapses")?,
                last_review: row.get("last_review")?,
                created_at: row.get("created_at")?,
                updated_at: row.get("updated_at")?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for row in rows {
        let Some(new_id) = row.item_id.and_then(|id| mapping.get(&id).copied()) else {
            continue;
        };
        connection.execute(
            "INSERT OR REPLACE INTO content_cards (
                content_id, card_json, due, state, reps, lapses, last_review,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                new_id,
                row.card_json.unwrap_or_else(|| "{}".to_string()),
                row.due.unwrap_or_default(),
                row.state.unwrap_or(1),
                row.reps.unwrap_or(0),
                row.lapses.unwrap_or(0),
                row.last_review,
                row.created_at.unwrap_or_default(),
                row.updated_at.unwrap_or_default(),
            ],
        )?;
    }
    Ok(())
}

struct OldReview {
    item_id: Option<i64>,
    rating: Option<i64>,
    review_json: Option<String>,
    reviewed_at: Option<String>,
}

fn migrate_reviews(
    connection: &Connection,
    source_table: &str,
    id_column: &str,
    mapping: &HashMap<i64, i64>,
) -> Result<(), StorageError> {
    if !table_exists(connection, source_table)? {
        return Ok(());
    }
    let columns = table_columns(connection, source_table)?;
    let order = if columns.iter().any(|column| column == "id") {
        "ORDER BY id ASC"
    } else {
        "ORDER BY reviewed_at ASC"
    };
    let sql = format!(
        "SELECT {} FROM {source_table} {order}",
        [
            select_expr(&columns, id_column, "NULL"),
            select_expr(&columns, "rating", "0"),
            select_expr(&columns, "review_json", "'{}'"),
            select_expr(&columns, "reviewed_at", "''"),
        ]
        .join(", ")
    );
    let rows = {
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map([], |row| {
            Ok(OldReview {
                item_id: row.get(id_column)?,
                rating: row.get("rating").ok(),
                review_json: row.get("review_json")?,
                reviewed_at: row.get("reviewed_at")?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for row in rows {
        let Some(new_id) = row.item_id.and_then(|id| mapping.get(&id).copied()) else {
            continue;
        };
        connection.execute(
            "INSERT INTO reviews (uid, content_id, rating, review_json, reviewed_at) \
             VALUES (?, ?, ?, ?, ?)",
            params![
                Uuid::new_v4().to_string(),
                new_id,
                row.rating.unwrap_or(0),
                row.review_json.unwrap_or_else(|| "{}".to_string()),
                row.reviewed_at.unwrap_or_default(),
            ],
        )?;
    }
    Ok(())
}

fn backfill_collection_content_text_hash(connection: &Connection) -> Result<(), StorageError> {
    if !table_exists(connection, "collection_contents")? {
        return Ok(());
    }
    connection.execute_batch(
        r#"
        UPDATE collection_contents
        SET text_hash = (
            SELECT c.text_hash FROM contents c WHERE c.id = collection_contents.content_id
        )
        WHERE EXISTS (
            SELECT 1 FROM contents c
            WHERE c.id = collection_contents.content_id
              AND c.text_hash != collection_contents.text_hash
        );
        "#,
    )?;
    Ok(())
}

fn backfill_content_text_hash(connection: &Connection) -> Result<(), StorageError> {
    let rows = {
        let mut statement =
            connection.prepare("SELECT id, text FROM contents WHERE text_hash = ''")?;
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, i64>("id")?, row.get::<_, String>("text")?))
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for (id, text) in rows {
        connection.execute(
            "UPDATE contents SET text_hash = ? WHERE id = ?",
            (text_hash(&text), id),
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initialises_merged_schema_and_backfills_hash() {
        let dir = tempfile::tempdir().expect("temp dir");
        let database = dir.path().join("dianwo.db");
        let storage = Storage::new(database.clone());
        storage.initialize().expect("initialise");
        assert!(!migration_backup_path(&database).exists());
        {
            let connection = Connection::open(&database).expect("open");
            connection
                .execute(
                    "INSERT INTO contents (kind, text, text_hash, created_at, updated_at) \
                     VALUES ('sentence', 'Hello there.', '', 'now', 'now')",
                    [],
                )
                .expect("insert content");
        }
        let reinitialised = Storage::new(database.clone());
        reinitialised.initialize().expect("initialise again");
        let connection = Connection::open(&database).expect("open");
        let hash: String = connection
            .query_row("SELECT text_hash FROM contents LIMIT 1", [], |row| {
                row.get(0)
            })
            .expect("content hash");
        assert_eq!(hash, text_hash("Hello there."));
    }

    #[test]
    fn drops_voice_column_from_existing_contents() {
        let dir = tempfile::tempdir().expect("temp dir");
        let database = dir.path().join("dianwo.db");
        let storage = Storage::new(database.clone());
        storage.initialize().expect("initialise");
        {
            let connection = Connection::open(&database).expect("open");
            connection
                .execute_batch("ALTER TABLE contents ADD COLUMN voice TEXT")
                .expect("add voice column");
            connection
                .execute_batch("ALTER TABLE contents ADD COLUMN speed REAL DEFAULT 1.0")
                .expect("add speed column");
        }
        let storage = Storage::new(database.clone());
        storage.initialize().expect("initialise again");
        let connection = Connection::open(&database).expect("open");
        let columns = table_columns(&connection, "contents").expect("columns");
        assert!(!columns.iter().any(|column| column == "voice"));
        assert!(!columns.iter().any(|column| column == "speed"));
    }

    #[test]
    fn drops_obsolete_unique_indexes_on_contents() {
        let dir = tempfile::tempdir().expect("temp dir");
        let database = dir.path().join("dianwo.db");
        let storage = Storage::new(database.clone());
        storage.initialize().expect("initialise");
        {
            let connection = Connection::open(&database).expect("open");
            connection
                .execute_batch(
                    r#"
                    CREATE UNIQUE INDEX uq_contents_word_hash
                        ON contents(text_hash) WHERE kind = 'word';
                    CREATE UNIQUE INDEX uq_contents_word_lemma
                        ON contents(lemma) WHERE kind = 'word' AND lemma IS NOT NULL;
                    CREATE UNIQUE INDEX uq_contents_lexical_hash
                        ON contents(text_hash) WHERE kind IN ('word', 'phrase');
                    CREATE UNIQUE INDEX uq_contents_lexical_lemma
                        ON contents(lemma) WHERE kind IN ('word', 'phrase') AND lemma IS NOT NULL;
                    "#,
                )
                .expect("obsolete indexes");
        }
        let storage = Storage::new(database.clone());
        storage.initialize().expect("drop obsolete indexes");
        assert!(migration_backup_path(&database).exists());
        let connection = Connection::open(&database).expect("open");
        for index in [
            "uq_contents_word_hash",
            "uq_contents_word_lemma",
            "uq_contents_lexical_hash",
            "uq_contents_lexical_lemma",
        ] {
            assert!(!index_exists(&connection, index).expect("index exists"));
        }
        assert!(index_exists(&connection, "idx_contents_text_hash").expect("index exists"));
    }

    #[test]
    fn migrates_embedded_cards_to_content_cards() {
        let dir = tempfile::tempdir().expect("temp dir");
        let database = dir.path().join("dianwo.db");
        {
            let connection = Connection::open(&database).expect("open");
            connection
                .execute_batch(
                    r#"
                    CREATE TABLE contents (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        kind TEXT NOT NULL,
                        text TEXT NOT NULL,
                        lemma TEXT,
                        text_hash TEXT NOT NULL DEFAULT '',
                        translation TEXT,
                        practice_count INTEGER NOT NULL DEFAULT 0,
                        last_practiced_at TEXT,
                        best_accuracy REAL,
                        meta TEXT NOT NULL DEFAULT '{}',
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        card_json TEXT,
                        due TEXT,
                        state INTEGER,
                        reps INTEGER NOT NULL DEFAULT 0,
                        lapses INTEGER NOT NULL DEFAULT 0,
                        last_review TEXT
                    );
                    INSERT INTO contents (
                        kind, text, lemma, text_hash, created_at, updated_at,
                        card_json, due, state, reps, lapses, last_review
                    ) VALUES (
                        'word', 'apple', 'apple', 'apple-hash', 'c1', 'u1',
                        '{"card_id":1}', '2026-01-01T00:00:00+00:00', 2, 4, 2,
                        '2025-12-01T00:00:00+00:00'
                    );
                    "#,
                )
                .expect("embedded card schema");
        }
        let storage = Storage::new(database.clone());
        storage.initialize().expect("migrate embedded card");
        assert!(migration_backup_path(&database).exists());
        let connection = Connection::open(&database).expect("open");
        let content_columns = table_columns(&connection, "contents").expect("columns");
        for column in ["card_json", "due", "state", "reps", "lapses", "last_review"] {
            assert!(!content_columns.iter().any(|item| item == column));
        }
        let row = connection
            .query_row(
                "SELECT card_json, due, state, reps, lapses, last_review \
                 FROM content_cards WHERE content_id = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, i64>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .expect("card row");
        assert_eq!(row.0, "{\"card_id\":1}");
        assert_eq!(row.1, "2026-01-01T00:00:00+00:00");
        assert_eq!(row.2, 2);
        assert_eq!(row.3, 4);
        assert_eq!(row.4, 2);
        assert_eq!(row.5.as_deref(), Some("2025-12-01T00:00:00+00:00"));
    }

    #[test]
    fn merges_existing_cards_table_into_content_cards() {
        let dir = tempfile::tempdir().expect("temp dir");
        let database = dir.path().join("dianwo.db");
        let storage = Storage::new(database.clone());
        storage.initialize().expect("initialise");
        {
            let connection = Connection::open(&database).expect("open");
            connection
                .execute_batch(
                    r#"
                    CREATE TABLE cards (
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
                    INSERT INTO contents (kind, text, text_hash, created_at, updated_at)
                    VALUES ('word', 'apple', 'hash', 'now', 'now');
                    INSERT INTO cards (content_id, card_json, due, state, reps, lapses, last_review, created_at, updated_at)
                    VALUES (1, '{"card_id":1}', '2026-01-01T00:00:00+00:00', 2, 4, 2, '2025-12-01T00:00:00+00:00', 'now', 'now');
                    "#,
                )
                .expect("intermediate schema");
        }
        let storage = Storage::new(database.clone());
        storage.initialize().expect("merge cards");
        let backup_path = migration_backup_path(&database);
        assert!(backup_path.exists());
        {
            let backup = Connection::open(&backup_path).expect("open backup");
            assert!(table_exists(&backup, "cards").expect("backup cards"));
            let count: i64 = backup
                .query_row("SELECT COUNT(*) FROM cards", [], |row| row.get(0))
                .expect("backup card count");
            assert_eq!(count, 1);
        }
        let connection = Connection::open(&database).expect("open");
        assert!(!table_exists(&connection, "cards").expect("exists"));
        let row = connection
            .query_row(
                "SELECT card_json, due, state, reps, lapses, last_review \
                 FROM content_cards WHERE content_id = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, i64>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .expect("merged content");
        assert_eq!(row.0, "{\"card_id\":1}");
        assert_eq!(row.1, "2026-01-01T00:00:00+00:00");
        assert_eq!(row.2, 2);
        assert_eq!(row.3, 4);
        assert_eq!(row.4, 2);
        assert_eq!(row.5.as_deref(), Some("2025-12-01T00:00:00+00:00"));
    }

    #[test]
    fn migrates_contents_collection_id_to_join_table() {
        let dir = tempfile::tempdir().expect("temp dir");
        let database = dir.path().join("dianwo.db");
        let storage = Storage::new(database.clone());
        storage.initialize().expect("initialise");
        {
            let connection = Connection::open(&database).expect("open");
            connection
                .execute_batch(
                    r#"
                    INSERT INTO collections (name, color, created_at, updated_at)
                    VALUES ('Deck', '#3d8bff', 'c1', 'u1');
                    INSERT INTO contents (kind, text, lemma, text_hash, created_at, updated_at)
                    VALUES ('word', 'apple', 'apple', 'hash', 'c-content', 'u-content');
                    ALTER TABLE contents ADD COLUMN collection_id INTEGER;
                    UPDATE contents SET collection_id = 1 WHERE id = 1;
                    CREATE INDEX idx_contents_collection ON contents(collection_id);
                    CREATE UNIQUE INDEX uq_contents_sentence_hash
                        ON contents(collection_id, text_hash)
                        WHERE kind = 'sentence' AND collection_id IS NOT NULL;
                    "#,
                )
                .expect("old contents schema");
        }
        let storage = Storage::new(database.clone());
        storage.initialize().expect("migrate collection membership");
        assert!(migration_backup_path(&database).exists());
        let connection = Connection::open(&database).expect("open");
        let columns = table_columns(&connection, "contents").expect("columns");
        assert!(!columns.iter().any(|column| column == "collection_id"));
        let links: Vec<(i64, i64)> = connection
            .prepare("SELECT collection_id, content_id FROM collection_contents")
            .expect("prepare links")
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .expect("query links")
            .collect::<Result<Vec<_>, _>>()
            .expect("links");
        assert_eq!(links, vec![(1, 1)]);
    }

    #[test]
    fn migrates_collection_contents_text_hash_and_drops_triggers() {
        let dir = tempfile::tempdir().expect("temp dir");
        let database = dir.path().join("dianwo.db");
        {
            let connection = Connection::open(&database).expect("open");
            connection
                .execute_batch(
                    r#"
                    CREATE TABLE collections (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                        color TEXT NOT NULL DEFAULT '#3d8bff',
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                    CREATE TABLE contents (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        kind TEXT NOT NULL,
                        text TEXT NOT NULL,
                        lemma TEXT,
                        text_hash TEXT NOT NULL DEFAULT '',
                        translation TEXT,
                        practice_count INTEGER NOT NULL DEFAULT 0,
                        last_practiced_at TEXT,
                        best_accuracy REAL,
                        meta TEXT NOT NULL DEFAULT '{}',
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        card_json TEXT,
                        due TEXT,
                        state INTEGER,
                        reps INTEGER NOT NULL DEFAULT 0,
                        lapses INTEGER NOT NULL DEFAULT 0,
                        last_review TEXT
                    );
                    CREATE TABLE collection_contents (
                        collection_id INTEGER NOT NULL,
                        content_id INTEGER NOT NULL,
                        created_at TEXT NOT NULL,
                        PRIMARY KEY (collection_id, content_id)
                    );
                    CREATE TABLE reviews (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        content_id INTEGER NOT NULL,
                        rating INTEGER NOT NULL,
                        review_json TEXT NOT NULL DEFAULT '{}',
                        reviewed_at TEXT NOT NULL
                    );
                    CREATE TRIGGER trg_collection_contents_sentence_insert
                    BEFORE INSERT ON collection_contents
                    BEGIN SELECT 1; END;
                    CREATE TRIGGER trg_contents_sentence_hash_update
                    BEFORE UPDATE OF text_hash ON contents
                    BEGIN SELECT 1; END;
                    INSERT INTO collections (name, color, created_at, updated_at)
                    VALUES ('Deck', '#3d8bff', 'c1', 'u1');
                    INSERT INTO contents (kind, text, lemma, text_hash, created_at, updated_at)
                    VALUES ('word', 'apple', 'apple', 'apple-hash', 'c1', 'u1');
                    INSERT INTO collection_contents (collection_id, content_id, created_at)
                    VALUES (1, 1, 'c1');
                    "#,
                )
                .expect("previous schema");
        }
        let storage = Storage::new(database.clone());
        storage.initialize().expect("migrate text hash");
        assert!(migration_backup_path(&database).exists());
        let connection = Connection::open(&database).expect("open");
        let columns = table_columns(&connection, "collection_contents").expect("columns");
        assert!(columns.iter().any(|column| column == "text_hash"));
        let text_hash: String = connection
            .query_row(
                "SELECT text_hash FROM collection_contents WHERE content_id = 1",
                [],
                |row| row.get(0),
            )
            .expect("text hash");
        assert_eq!(text_hash, "apple-hash");
        for trigger in [
            "trg_collection_contents_sentence_insert",
            "trg_contents_sentence_hash_update",
        ] {
            assert!(!trigger_exists(&connection, trigger).expect("trigger exists"));
        }
        let index_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master \
                 WHERE type = 'index' AND name = 'idx_collection_contents_text_hash'",
                [],
                |row| row.get(0),
            )
            .expect("index count");
        assert_eq!(index_count, 1);
    }

    #[test]
    fn migrates_legacy_words_sentences_cards_and_reviews() {
        let dir = tempfile::tempdir().expect("temp dir");
        let database = dir.path().join("dianwo.db");
        {
            let connection = Connection::open(&database).expect("open");
            connection
                .execute_batch(
                    r#"
                    CREATE TABLE collections (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                    CREATE TABLE words (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        lemma TEXT NOT NULL,
                        display TEXT NOT NULL,
                        text_hash TEXT NOT NULL DEFAULT '',
                        upos TEXT,
                        phonetic TEXT,
                        meaning TEXT,
                        inflections_json TEXT NOT NULL DEFAULT '[]',
                        collocations_json TEXT NOT NULL DEFAULT '[]',
                        examples_json TEXT NOT NULL DEFAULT '[]',
                        generated_at TEXT,
                        collection_id INTEGER REFERENCES collections(id) ON DELETE SET NULL,
                        kind TEXT NOT NULL DEFAULT 'word',
                        language TEXT NOT NULL DEFAULT 'en',
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        UNIQUE(lemma, language)
                    );
                    CREATE TABLE sentences (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        text TEXT NOT NULL,
                        text_hash TEXT NOT NULL DEFAULT '',
                        translation TEXT,
                        voice TEXT,
                        speed REAL NOT NULL DEFAULT 1.0,
                        collection_id INTEGER REFERENCES collections(id) ON DELETE SET NULL,
                        chunks_json TEXT NOT NULL,
                        units_json TEXT NOT NULL,
                        practice_count INTEGER NOT NULL DEFAULT 0,
                        last_practiced_at TEXT,
                        best_accuracy REAL,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                    CREATE TABLE word_cards (
                        word_id INTEGER PRIMARY KEY REFERENCES words(id) ON DELETE CASCADE,
                        card_json TEXT NOT NULL,
                        due TEXT NOT NULL,
                        state INTEGER NOT NULL,
                        reps INTEGER NOT NULL DEFAULT 0,
                        lapses INTEGER NOT NULL DEFAULT 0,
                        last_review TEXT,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                    CREATE TABLE sentence_cards (
                        sentence_id INTEGER PRIMARY KEY REFERENCES sentences(id) ON DELETE CASCADE,
                        card_json TEXT NOT NULL,
                        due TEXT NOT NULL,
                        state INTEGER NOT NULL,
                        reps INTEGER NOT NULL DEFAULT 0,
                        lapses INTEGER NOT NULL DEFAULT 0,
                        last_review TEXT,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                    CREATE TABLE word_reviews (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
                        rating INTEGER NOT NULL,
                        review_json TEXT NOT NULL,
                        reviewed_at TEXT NOT NULL
                    );
                    CREATE TABLE sentence_reviews (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
                        rating INTEGER NOT NULL,
                        review_json TEXT NOT NULL,
                        reviewed_at TEXT NOT NULL
                    );
                    INSERT INTO collections (name, created_at, updated_at) VALUES ('Deck', 'c1', 'u1');
                    INSERT INTO words (lemma, display, text_hash, meaning, phonetic, kind, collection_id, created_at, updated_at)
                    VALUES ('apple', 'apple', '', '苹果', '/ˈæpəl/', 'word', 1, 'c-word', 'u-word');
                    INSERT INTO sentences (text, translation, voice, speed, collection_id, chunks_json, units_json, practice_count, created_at, updated_at)
                    VALUES ('I like apples.', '我喜欢苹果。', 'af_heart', 1.2, 1, '[{"index":0,"text":"I like","translation":null,"role":"main","role_label":"主干","start_char":0,"end_char":6}]', '[]', 2, 'c-sentence', 'u-sentence');
                    INSERT INTO word_cards (word_id, card_json, due, state, reps, lapses, last_review, created_at, updated_at)
                    VALUES (1, '{"card_id":1}', '2026-01-01T00:00:00+00:00', 2, 3, 1, '2025-12-01T00:00:00+00:00', 'c-card', 'u-card');
                    INSERT INTO sentence_cards (sentence_id, card_json, due, state, reps, lapses, last_review, created_at, updated_at)
                    VALUES (1, '{"card_id":2}', '2026-01-02T00:00:00+00:00', 1, 0, 0, NULL, 'c-scard', 'u-scard');
                    INSERT INTO word_reviews (word_id, rating, review_json, reviewed_at) VALUES (1, 3, '{}', '2025-12-01T00:00:00+00:00');
                    INSERT INTO sentence_reviews (sentence_id, rating, review_json, reviewed_at) VALUES (1, 4, '{}', '2025-12-02T00:00:00+00:00');
                    "#,
                )
                .expect("legacy schema");
        }

        let storage = Storage::new(database.clone());
        storage.initialize().expect("migrate");
        let backup_path = migration_backup_path(&database);
        assert!(backup_path.exists());
        {
            let backup = Connection::open(&backup_path).expect("open backup");
            let word_count: i64 = backup
                .query_row("SELECT COUNT(*) FROM words", [], |row| row.get(0))
                .expect("backup words");
            assert_eq!(word_count, 1);
            assert!(!table_exists(&backup, "contents").expect("backup contents"));
        }
        let connection = Connection::open(&database).expect("open");

        let mut statement = connection
            .prepare("SELECT id, kind, text, lemma, translation, practice_count, meta FROM contents ORDER BY id")
            .expect("prepare contents");
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>("id")?,
                    row.get::<_, String>("kind")?,
                    row.get::<_, String>("text")?,
                    row.get::<_, Option<String>>("lemma")?,
                    row.get::<_, Option<String>>("translation")?,
                    row.get::<_, i64>("practice_count")?,
                    row.get::<_, String>("meta")?,
                ))
            })
            .expect("query contents")
            .collect::<Result<Vec<_>, _>>()
            .expect("rows");
        assert_eq!(rows.len(), 2);
        let word = &rows[0];
        assert_eq!(word.1, "word");
        assert_eq!(word.2, "apple");
        assert_eq!(word.3.as_deref(), Some("apple"));
        assert_eq!(word.4.as_deref(), Some("苹果"));
        assert_eq!(word.5, 0);
        let word_meta: ContentMeta = serde_json::from_str(&word.6).expect("word meta");
        assert_eq!(word_meta.phonetic.as_deref(), Some("/ˈæpəl/"));
        assert_eq!(word_meta.language.as_deref(), Some("en"));

        let sentence = &rows[1];
        assert_eq!(sentence.1, "sentence");
        assert_eq!(sentence.2, "I like apples.");
        assert_eq!(sentence.4.as_deref(), Some("我喜欢苹果。"));
        assert_eq!(sentence.5, 2);
        let sentence_meta: ContentMeta = serde_json::from_str(&sentence.6).expect("sentence meta");
        assert_eq!(sentence_meta.chunks.len(), 1);
        assert_eq!(sentence_meta.chunks[0].text, "I like");

        let cards: Vec<(i64, i64, i64, i64)> = connection
            .prepare(
                "SELECT content_id, state, reps, lapses FROM content_cards \
                 ORDER BY content_id",
            )
            .expect("prepare cards")
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .expect("query cards")
            .collect::<Result<Vec<_>, _>>()
            .expect("cards");
        assert_eq!(cards, vec![(1, 2, 3, 1), (2, 1, 0, 0)]);

        let review_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM reviews", [], |row| row.get(0))
            .expect("reviews");
        assert_eq!(review_count, 2);

        let links: Vec<(i64, i64)> = connection
            .prepare(
                "SELECT collection_id, content_id FROM collection_contents ORDER BY content_id",
            )
            .expect("prepare links")
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .expect("query links")
            .collect::<Result<Vec<_>, _>>()
            .expect("links");
        assert_eq!(links, vec![(1, 1), (1, 2)]);

        for table in LEGACY_TABLES {
            assert!(
                !table_exists(&connection, table).expect("exists"),
                "{table} should be dropped"
            );
        }
        assert!(!table_exists(&connection, "cards").expect("exists"));
        let collection_color: String = connection
            .query_row("SELECT color FROM collections WHERE id = 1", [], |row| {
                row.get(0)
            })
            .expect("collection color");
        assert_eq!(collection_color, "#3d8bff");
        let missing_review_uids: i64 = connection
            .query_row("SELECT COUNT(*) FROM reviews WHERE uid = ''", [], |row| {
                row.get(0)
            })
            .expect("review uids");
        assert_eq!(missing_review_uids, 0);
        let review_outbox_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM outbox WHERE entity_type = 'review'",
                [],
                |row| row.get(0),
            )
            .expect("review outbox");
        assert_eq!(review_outbox_count, 2);
        let progress_outbox_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM outbox WHERE entity_type = 'progress'",
                [],
                |row| row.get(0),
            )
            .expect("progress outbox");
        assert_eq!(progress_outbox_count, 2);
    }

    #[test]
    fn failed_migration_rolls_back_and_keeps_backup() {
        let dir = tempfile::tempdir().expect("temp dir");
        let database = dir.path().join("dianwo.db");
        {
            let connection = Connection::open(&database).expect("open");
            connection
                .execute_batch(
                    r#"
                    CREATE TABLE collections (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                    CREATE TABLE sentences (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        text TEXT NOT NULL,
                        text_hash TEXT NOT NULL DEFAULT '',
                        collection_id INTEGER,
                        chunks_json TEXT NOT NULL DEFAULT '[]',
                        units_json TEXT NOT NULL DEFAULT '[]',
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                    INSERT INTO collections (name, created_at, updated_at) VALUES ('Deck', 'c1', 'u1');
                    INSERT INTO sentences (text, collection_id, chunks_json, units_json, created_at, updated_at)
                    VALUES ('Duplicate sentence.', 1, '[]', '[]', 'now', 'now');
                    INSERT INTO sentences (text, collection_id, chunks_json, units_json, created_at, updated_at)
                    VALUES ('Duplicate sentence.', 1, '[]', '[]', 'now', 'now');
                    "#,
                )
                .expect("duplicate legacy schema");
        }

        let storage = Storage::new(database.clone());
        assert!(storage.initialize().is_err());

        let backup_path = migration_backup_path(&database);
        assert!(backup_path.exists());
        {
            let backup = Connection::open(&backup_path).expect("open backup");
            let count: i64 = backup
                .query_row("SELECT COUNT(*) FROM sentences", [], |row| row.get(0))
                .expect("backup sentences");
            assert_eq!(count, 2);
        }

        let connection = Connection::open(&database).expect("open");
        assert!(table_exists(&connection, "sentences").expect("sentences"));
        let sentence_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM sentences", [], |row| row.get(0))
            .expect("sentence count");
        assert_eq!(sentence_count, 2);
        assert!(!table_exists(&connection, "contents").expect("contents"));
    }
}
