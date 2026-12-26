use std::collections::HashSet;

use chrono::{DateTime, FixedOffset};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use uuid::Uuid;

use super::hash::text_hash;
use super::import::content_fingerprint;
use super::types::ContentKind;
use super::{Storage, StorageError};
use crate::sync::{
    SyncCollection, SyncContent, SyncExport, SyncProgress, SyncProgressCard, SyncReference,
    SyncReferenceFork, SyncReferenceOverride, SyncReferenceRequest, SyncReport, SyncResponse,
    SyncReview,
};

fn parse_timestamp(value: &str) -> Option<DateTime<FixedOffset>> {
    DateTime::parse_from_rfc3339(value).ok()
}

pub(super) fn timestamp_newer(left: &str, right: &str) -> bool {
    match (parse_timestamp(left), parse_timestamp(right)) {
        (Some(left), Some(right)) => left > right,
        _ => left > right,
    }
}

pub(super) fn enqueue_outbox(
    connection: &Connection,
    entity_type: &str,
    entity_uid: &str,
    now: &str,
) -> Result<(), StorageError> {
    connection.execute(
        "INSERT INTO outbox (entity_type, entity_uid, created_at) VALUES (?, ?, ?)",
        params![entity_type, entity_uid, now],
    )?;
    Ok(())
}

pub(super) fn save_tombstone(
    connection: &Connection,
    entity_type: &str,
    entity_uid: &str,
    payload: &str,
    deleted_at: &str,
) -> Result<(), StorageError> {
    connection.execute(
        "INSERT INTO sync_tombstones (entity_type, entity_uid, payload, deleted_at) \
         VALUES (?, ?, ?, ?) \
         ON CONFLICT(entity_type, entity_uid) DO UPDATE SET \
           payload = excluded.payload, deleted_at = excluded.deleted_at",
        params![entity_type, entity_uid, payload, deleted_at],
    )?;
    Ok(())
}

pub(super) fn build_collection_record(
    connection: &Connection,
    uid: &str,
) -> Result<Option<SyncCollection>, StorageError> {
    let row = connection
        .query_row(
            "SELECT uid, name, color, created_at, updated_at, fork_mode, source_collection_id \
             FROM collections WHERE uid = ?",
            [uid],
            |row| {
                Ok(SyncCollection {
                    uid: row.get(0)?,
                    name: row.get(1)?,
                    color: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                    deleted: false,
                    fork_mode: row.get(5)?,
                    source_collection_id: row.get(6)?,
                })
            },
        )
        .optional()?;
    Ok(row)
}

pub(super) fn build_content_record_for_uid(
    connection: &Connection,
    uid: &str,
    exclude_collection_id: Option<i64>,
) -> Result<Option<SyncContent>, StorageError> {
    let row = connection
        .query_row(
            "SELECT id, uid, kind, text, translation, meta, created_at, updated_at \
             FROM contents WHERE uid = ?",
            [uid],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                ))
            },
        )
        .optional()?;
    let Some((id, uid, kind, text, translation, meta_json, created_at, updated_at)) = row else {
        return Ok(None);
    };
    let mut statement = if exclude_collection_id.is_some() {
        connection.prepare(
            "SELECT col.uid FROM collection_contents cc \
             JOIN collections col ON col.id = cc.collection_id \
             WHERE cc.content_id = ? AND col.uid <> '' AND col.id != ? \
             ORDER BY col.created_at ASC, col.id ASC",
        )?
    } else {
        connection.prepare(
            "SELECT col.uid FROM collection_contents cc \
             JOIN collections col ON col.id = cc.collection_id \
             WHERE cc.content_id = ? AND col.uid <> '' \
             ORDER BY col.created_at ASC, col.id ASC",
        )?
    };
    let collection_uids: Vec<String> = if let Some(exclude) = exclude_collection_id {
        statement
            .query_map(params![id, exclude], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?
    } else {
        statement
            .query_map(params![id], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?
    };
    let meta: Value = serde_json::from_str(&meta_json).unwrap_or(Value::Null);
    Ok(Some(SyncContent {
        uid,
        kind,
        text,
        translation,
        meta,
        collection_uids,
        created_at,
        updated_at,
        deleted: false,
    }))
}

pub(super) fn build_content_record_by_id(
    connection: &Connection,
    content_id: i64,
    exclude_collection_id: Option<i64>,
) -> Result<Option<SyncContent>, StorageError> {
    let uid = connection
        .query_row(
            "SELECT uid FROM contents WHERE id = ?",
            [content_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    match uid {
        Some(uid) if !uid.is_empty() => {
            build_content_record_for_uid(connection, &uid, exclude_collection_id)
        }
        _ => Ok(None),
    }
}

fn get_sync_cursor(connection: &Connection) -> Result<i64, StorageError> {
    let value: Option<String> = connection
        .query_row(
            "SELECT value FROM sync_state WHERE key = 'cursor'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    Ok(value
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0))
}

fn set_sync_cursor(connection: &Connection, cursor: i64) -> Result<(), StorageError> {
    connection.execute(
        "INSERT INTO sync_state (key, value) VALUES ('cursor', ?) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [cursor.to_string()],
    )?;
    Ok(())
}

fn clear_pending(
    connection: &Connection,
    entity_type: &str,
    entity_uid: &str,
) -> Result<(), StorageError> {
    connection.execute(
        "DELETE FROM outbox WHERE entity_type = ? AND entity_uid = ?",
        params![entity_type, entity_uid],
    )?;
    connection.execute(
        "DELETE FROM sync_tombstones WHERE entity_type = ? AND entity_uid = ?",
        params![entity_type, entity_uid],
    )?;
    Ok(())
}

fn tombstone_record(
    connection: &Connection,
    entity_type: &str,
    entity_uid: &str,
) -> Result<Option<String>, StorageError> {
    connection
        .query_row(
            "SELECT payload FROM sync_tombstones WHERE entity_type = ? AND entity_uid = ?",
            params![entity_type, entity_uid],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(StorageError::from)
}

fn resolve_local_collection_ids(
    connection: &Connection,
    collection_uids: &[String],
) -> Result<Vec<i64>, StorageError> {
    let mut ids = Vec::new();
    for uid in collection_uids {
        if uid.is_empty() {
            continue;
        }
        let id: Option<i64> = connection
            .query_row("SELECT id FROM collections WHERE uid = ?", [uid], |row| {
                row.get(0)
            })
            .optional()?;
        if let Some(id) = id {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    Ok(ids)
}

fn delete_local_collection(
    connection: &Connection,
    collection_id: i64,
    collection_uid: &str,
) -> Result<(), StorageError> {
    let exclusive_ids: Vec<i64> = {
        let mut statement = connection.prepare(
            "SELECT cc.content_id FROM collection_contents cc \
             WHERE cc.collection_id = ? \
               AND NOT EXISTS (SELECT 1 FROM collection_contents other \
                               WHERE other.content_id = cc.content_id \
                                 AND other.collection_id != ?)",
        )?;
        statement
            .query_map(params![collection_id, collection_id], |row| row.get(0))?
            .collect::<Result<Vec<_>, _>>()?
    };
    for content_id in exclusive_ids {
        let uid: Option<String> = connection
            .query_row(
                "SELECT uid FROM contents WHERE id = ?",
                [content_id],
                |row| row.get(0),
            )
            .optional()?;
        connection.execute("DELETE FROM contents WHERE id = ?", [content_id])?;
        if let Some(uid) = uid {
            if !uid.is_empty() {
                clear_pending(connection, "content", &uid)?;
            }
        }
    }
    connection.execute("DELETE FROM collections WHERE id = ?", [collection_id])?;
    clear_pending(connection, "collection", collection_uid)?;
    Ok(())
}

fn apply_remote_collection(
    connection: &Connection,
    remote: &SyncCollection,
) -> Result<(), StorageError> {
    let local: Option<(i64, String)> = connection
        .query_row(
            "SELECT id, updated_at FROM collections WHERE uid = ?",
            [&remote.uid],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let tombstone = tombstone_record(connection, "collection", &remote.uid)?;
    let local_deleted_at = tombstone
        .as_deref()
        .and_then(|payload| serde_json::from_str::<SyncCollection>(payload).ok())
        .map(|record| record.updated_at);

    if remote.deleted {
        if let Some((collection_id, local_updated_at)) = local {
            if timestamp_newer(&local_updated_at, &remote.updated_at) {
                enqueue_outbox(connection, "collection", &remote.uid, &local_updated_at)?;
            } else {
                delete_local_collection(connection, collection_id, &remote.uid)?;
            }
        } else if let Some(local_deleted_at) = local_deleted_at {
            if !timestamp_newer(&local_deleted_at, &remote.updated_at) {
                clear_pending(connection, "collection", &remote.uid)?;
            }
        } else {
            clear_pending(connection, "collection", &remote.uid)?;
        }
        return Ok(());
    }

    if let Some((collection_id, local_updated_at)) = local {
        if timestamp_newer(&local_updated_at, &remote.updated_at) {
            enqueue_outbox(connection, "collection", &remote.uid, &local_updated_at)?;
            return Ok(());
        }
        connection.execute(
            "UPDATE collections SET name = ?, color = ?, created_at = ?, updated_at = ? \
             WHERE id = ?",
            params![
                remote.name,
                remote.color,
                remote.created_at,
                remote.updated_at,
                collection_id
            ],
        )?;
        clear_pending(connection, "collection", &remote.uid)?;
        return Ok(());
    }

    if let Some(local_deleted_at) = local_deleted_at {
        if timestamp_newer(&local_deleted_at, &remote.updated_at) {
            enqueue_outbox(connection, "collection", &remote.uid, &local_deleted_at)?;
            return Ok(());
        }
    }

    let existing_by_name: Option<(i64, String, String)> = connection
        .query_row(
            "SELECT id, uid, updated_at FROM collections WHERE name = ? COLLATE NOCASE",
            [&remote.name],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    if let Some((collection_id, old_uid, old_updated_at)) = existing_by_name {
        if timestamp_newer(&old_updated_at, &remote.updated_at) {
            enqueue_outbox(connection, "collection", &old_uid, &old_updated_at)?;
            return Ok(());
        }
        connection.execute(
            "UPDATE collections SET uid = ?, name = ?, color = ?, created_at = ?, updated_at = ? \
             WHERE id = ?",
            params![
                remote.uid,
                remote.name,
                remote.color,
                remote.created_at,
                remote.updated_at,
                collection_id
            ],
        )?;
        connection.execute(
            "UPDATE outbox SET entity_uid = ? WHERE entity_type = 'collection' AND entity_uid = ?",
            params![remote.uid, old_uid],
        )?;
        connection.execute(
            "DELETE FROM sync_tombstones WHERE entity_type = 'collection' AND entity_uid = ?",
            [&old_uid],
        )?;
        clear_pending(connection, "collection", &remote.uid)?;
        return Ok(());
    }

    connection.execute(
        "INSERT INTO collections (uid, name, color, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?)",
        params![
            remote.uid,
            remote.name,
            remote.color,
            remote.created_at,
            remote.updated_at
        ],
    )?;
    clear_pending(connection, "collection", &remote.uid)?;
    Ok(())
}

fn replace_content_collections(
    connection: &Connection,
    content_id: i64,
    text_hash: &str,
    collection_uids: &[String],
    created_at: &str,
) -> Result<(), StorageError> {
    connection.execute(
        "DELETE FROM collection_contents WHERE content_id = ?",
        [content_id],
    )?;
    for collection_id in resolve_local_collection_ids(connection, collection_uids)? {
        connection.execute(
            "INSERT OR IGNORE INTO collection_contents \
             (collection_id, content_id, text_hash, created_at) VALUES (?, ?, ?, ?)",
            params![collection_id, content_id, text_hash, created_at],
        )?;
    }
    Ok(())
}

fn apply_remote_content(connection: &Connection, remote: &SyncContent) -> Result<(), StorageError> {
    let local: Option<(i64, String)> = connection
        .query_row(
            "SELECT id, updated_at FROM contents WHERE uid = ?",
            [&remote.uid],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let tombstone = tombstone_record(connection, "content", &remote.uid)?;
    let local_deleted_at = tombstone
        .as_deref()
        .and_then(|payload| serde_json::from_str::<SyncContent>(payload).ok())
        .map(|record| record.updated_at);

    if remote.deleted {
        if let Some((content_id, local_updated_at)) = local {
            if timestamp_newer(&local_updated_at, &remote.updated_at) {
                enqueue_outbox(connection, "content", &remote.uid, &local_updated_at)?;
            } else {
                connection.execute("DELETE FROM contents WHERE id = ?", [content_id])?;
                clear_pending(connection, "content", &remote.uid)?;
            }
        } else if let Some(local_deleted_at) = local_deleted_at {
            if !timestamp_newer(&local_deleted_at, &remote.updated_at) {
                clear_pending(connection, "content", &remote.uid)?;
            }
        } else {
            clear_pending(connection, "content", &remote.uid)?;
        }
        return Ok(());
    }

    let kind = ContentKind::parse(&remote.kind).unwrap_or(ContentKind::Word);
    let display = remote.text.trim();
    let hash = text_hash(display);
    let lemma = kind.is_lexical().then(|| display.to_lowercase());
    let meta_json = if remote.meta.is_null() {
        "{}".to_string()
    } else {
        serde_json::to_string(&remote.meta).unwrap_or_else(|_| "{}".to_string())
    };

    if let Some((content_id, local_updated_at)) = local {
        if timestamp_newer(&local_updated_at, &remote.updated_at) {
            enqueue_outbox(connection, "content", &remote.uid, &local_updated_at)?;
            return Ok(());
        }
        connection.execute(
            "UPDATE contents SET kind = ?, text = ?, lemma = ?, text_hash = ?, translation = ?, \
               meta = ?, created_at = ?, updated_at = ? WHERE id = ?",
            params![
                kind.as_str(),
                display,
                lemma,
                &hash,
                remote.translation,
                &meta_json,
                remote.created_at,
                remote.updated_at,
                content_id
            ],
        )?;
        replace_content_collections(
            connection,
            content_id,
            &hash,
            &remote.collection_uids,
            &remote.created_at,
        )?;
        clear_pending(connection, "content", &remote.uid)?;
        return Ok(());
    }

    if let Some(local_deleted_at) = local_deleted_at {
        if timestamp_newer(&local_deleted_at, &remote.updated_at) {
            enqueue_outbox(connection, "content", &remote.uid, &local_deleted_at)?;
            return Ok(());
        }
    }

    connection.execute(
        "INSERT INTO contents \
         (uid, kind, text, lemma, text_hash, translation, practice_count, \
          last_practiced_at, best_accuracy, meta, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?)",
        params![
            remote.uid,
            kind.as_str(),
            display,
            lemma,
            &hash,
            remote.translation,
            &meta_json,
            remote.created_at,
            remote.updated_at
        ],
    )?;
    let content_id = connection.last_insert_rowid();
    replace_content_collections(
        connection,
        content_id,
        &hash,
        &remote.collection_uids,
        &remote.created_at,
    )?;
    clear_pending(connection, "content", &remote.uid)?;
    Ok(())
}

fn is_reference_collection(connection: &Connection, uid: &str) -> Result<bool, StorageError> {
    let fork_mode: Option<String> = connection
        .query_row(
            "SELECT fork_mode FROM collections WHERE uid = ?",
            [uid],
            |row| row.get(0),
        )
        .optional()?;
    Ok(fork_mode.as_deref() == Some("snapshot"))
}

fn collection_sync_enabled(connection: &Connection, uid: &str) -> Result<bool, StorageError> {
    let value: Option<i64> = connection
        .query_row(
            "SELECT sync_enabled FROM collections WHERE uid = ?",
            [uid],
            |row| row.get(0),
        )
        .optional()?;
    Ok(value.map(|value| value != 0).unwrap_or(true))
}

pub(super) fn collections_allow_sync(
    connection: &Connection,
    collection_ids: &[i64],
) -> Result<bool, StorageError> {
    if collection_ids.is_empty() {
        return Ok(true);
    }
    for collection_id in collection_ids {
        let enabled: Option<i64> = connection
            .query_row(
                "SELECT sync_enabled FROM collections WHERE id = ?",
                [collection_id],
                |row| row.get(0),
            )
            .optional()?;
        if enabled.unwrap_or(1) != 0 {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn content_sync_allowed(
    connection: &Connection,
    content_id: i64,
) -> Result<bool, StorageError> {
    let collection_ids: Vec<i64> = {
        let mut statement = connection.prepare(
            "SELECT collection_id FROM collection_contents WHERE content_id = ?",
        )?;
        statement
            .query_map([content_id], |row| row.get(0))?
            .collect::<Result<Vec<_>, _>>()?
    };
    collections_allow_sync(connection, &collection_ids)
}

fn content_sync_enabled(connection: &Connection, uid: &str) -> Result<bool, StorageError> {
    let content_id: Option<i64> = connection
        .query_row(
            "SELECT id FROM contents WHERE uid = ?",
            [uid],
            |row| row.get(0),
        )
        .optional()?;
    match content_id {
        Some(content_id) => content_sync_allowed(connection, content_id),
        None => Ok(true),
    }
}

fn is_reference_content(connection: &Connection, uid: &str) -> Result<bool, StorageError> {
    let is_reference: i64 = connection.query_row(
        "SELECT (
            EXISTS(
                SELECT 1 FROM contents c
                JOIN collection_contents cc ON cc.content_id = c.id
                JOIN collections col ON col.id = cc.collection_id
                WHERE c.uid = ? AND col.fork_mode = 'snapshot'
            )
            OR EXISTS(
                SELECT 1 FROM reference_baselines WHERE local_content_uid = ?
            )
        )",
        params![uid, uid],
        |row| row.get(0),
    )?;
    if is_reference != 0 {
        return Ok(true);
    }
    if let Some(payload) = tombstone_record(connection, "content", uid)? {
        if let Ok(record) = serde_json::from_str::<SyncContent>(&payload) {
            for collection_uid in &record.collection_uids {
                if is_reference_collection(connection, collection_uid)? {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

fn apply_remote_reference(
    connection: &Connection,
    reference: &SyncReference,
) -> Result<(usize, usize), StorageError> {
    let collections: Vec<(i64, String)> = {
        let mut statement = connection.prepare(
            "SELECT id, fork_mode FROM collections WHERE source_collection_id = ? \
             ORDER BY id ASC",
        )?;
        statement
            .query_map([&reference.collection_id], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?
    };
    if collections.is_empty() {
        return Ok((0, 0));
    }
    let active_uids: HashSet<&str> = reference.active_uids.iter().map(String::as_str).collect();
    let now = crate::util::now_iso();
    let mut updated_contents = 0usize;
    for (collection_id, fork_mode) in &collections {
        if !reference.name.is_empty() {
            let current_name: Option<String> = connection
                .query_row(
                    "SELECT name FROM collections WHERE id = ?",
                    [collection_id],
                    |row| row.get(0),
                )
                .optional()?;
            if current_name.as_deref() != Some(reference.name.as_str()) {
                let conflict: i64 = connection.query_row(
                    "SELECT COUNT(*) FROM collections WHERE name = ? COLLATE NOCASE AND id <> ?",
                    params![&reference.name, collection_id],
                    |row| row.get(0),
                )?;
                if conflict == 0 {
                    connection.execute(
                        "UPDATE collections SET name = ? WHERE id = ?",
                        params![&reference.name, collection_id],
                    )?;
                }
            }
        }
        connection.execute(
            "UPDATE collections SET color = ?, source_revision = ?, updated_at = ? WHERE id = ?",
            params![&reference.color, reference.revision, &now, collection_id],
        )?;
        let local_collection_uid: Option<String> = connection
            .query_row(
                "SELECT uid FROM collections WHERE id = ?",
                [collection_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(uid) = local_collection_uid {
            clear_pending(connection, "collection", &uid)?;
        }

        if fork_mode == "reference" {
            for content in &reference.contents {
                if content.deleted {
                    continue;
                }
                let kind = ContentKind::parse(&content.kind).unwrap_or(ContentKind::Word);
                let display = content.text.trim();
                if display.is_empty() {
                    continue;
                }
                let hash = text_hash(display);
                let lemma = kind.is_lexical().then(|| display.to_lowercase());
                let meta_json = if content.meta.is_null() {
                    "{}".to_string()
                } else {
                    serde_json::to_string(&content.meta).unwrap_or_else(|_| "{}".to_string())
                };
                let new_baseline_hash = content_fingerprint(
                    kind.as_str(),
                    display,
                    content.translation.as_deref(),
                    &meta_json,
                );
                let baseline: Option<(String, String)> = connection
                    .query_row(
                        "SELECT local_content_uid, baseline_hash FROM reference_baselines \
                         WHERE collection_id = ? AND source_content_uid = ?",
                        params![collection_id, &content.uid],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;
                if let Some((local_uid, old_baseline_hash)) = baseline {
                    let current: Option<(i64, String, String, Option<String>, String)> = connection
                        .query_row(
                            "SELECT c.id, c.kind, c.text, c.translation, c.meta \
                             FROM collection_contents cc JOIN contents c ON c.id = cc.content_id \
                             WHERE cc.collection_id = ? AND c.uid = ?",
                            params![collection_id, &local_uid],
                            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
                        )
                        .optional()?;
                    if let Some((local_id, cur_kind, cur_text, cur_translation, cur_meta)) = current {
                        let current_hash = content_fingerprint(
                            &cur_kind,
                            &cur_text,
                            cur_translation.as_deref(),
                            &cur_meta,
                        );
                        if current_hash == old_baseline_hash {
                            connection.execute(
                                "UPDATE contents SET kind = ?, text = ?, lemma = ?, text_hash = ?, \
                                 translation = ?, meta = ?, updated_at = ? WHERE id = ?",
                                params![
                                    kind.as_str(),
                                    display,
                                    lemma,
                                    &hash,
                                    content.translation,
                                    &meta_json,
                                    &content.updated_at,
                                    local_id,
                                ],
                            )?;
                            connection.execute(
                                "UPDATE collection_contents SET text_hash = ? \
                                 WHERE collection_id = ? AND content_id = ?",
                                params![&hash, collection_id, local_id],
                            )?;
                        }
                        connection.execute(
                            "UPDATE reference_baselines SET baseline_hash = ? \
                             WHERE collection_id = ? AND local_content_uid = ?",
                            params![&new_baseline_hash, collection_id, &local_uid],
                        )?;
                        updated_contents += 1;
                    }
                } else {
                    let local_uid = Uuid::new_v4().to_string();
                    connection.execute(
                        r#"
                        INSERT INTO contents (
                            uid, kind, text, lemma, text_hash, translation,
                            practice_count, last_practiced_at, best_accuracy, meta, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?)
                        "#,
                        params![
                            &local_uid,
                            kind.as_str(),
                            display,
                            lemma,
                            &hash,
                            content.translation,
                            &meta_json,
                            &content.created_at,
                            &content.updated_at,
                        ],
                    )?;
                    let content_id = connection.last_insert_rowid();
                    connection.execute(
                        "INSERT OR IGNORE INTO collection_contents \
                         (collection_id, content_id, text_hash, is_reference, created_at) \
                         VALUES (?, ?, ?, 0, ?)",
                        params![collection_id, content_id, &hash, &content.created_at],
                    )?;
                    connection.execute(
                        "INSERT INTO reference_baselines \
                         (collection_id, local_content_uid, source_content_uid, baseline_hash) \
                         VALUES (?, ?, ?, ?)",
                        params![collection_id, &local_uid, &content.uid, &new_baseline_hash],
                    )?;
                    updated_contents += 1;
                }
            }

            let baselines: Vec<(String, String, String)> = {
                let mut statement = connection.prepare(
                    "SELECT local_content_uid, source_content_uid, baseline_hash \
                     FROM reference_baselines WHERE collection_id = ?",
                )?;
                statement
                    .query_map([collection_id], |row| {
                        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                    })?
                    .collect::<Result<Vec<_>, _>>()?
            };
            for (local_uid, source_uid, baseline_hash) in baselines {
                if active_uids.contains(source_uid.as_str()) {
                    continue;
                }
                let current: Option<(i64, String, String, Option<String>, String)> = connection
                    .query_row(
                        "SELECT c.id, c.kind, c.text, c.translation, c.meta \
                         FROM collection_contents cc JOIN contents c ON c.id = cc.content_id \
                         WHERE cc.collection_id = ? AND c.uid = ?",
                        params![collection_id, &local_uid],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
                    )
                    .optional()?;
                connection.execute(
                    "DELETE FROM reference_baselines WHERE collection_id = ? AND local_content_uid = ?",
                    params![collection_id, &local_uid],
                )?;
                if let Some((content_id, cur_kind, cur_text, cur_translation, cur_meta)) = current {
                    let current_hash = content_fingerprint(
                        &cur_kind,
                        &cur_text,
                        cur_translation.as_deref(),
                        &cur_meta,
                    );
                    if current_hash == baseline_hash {
                        connection.execute(
                            "DELETE FROM collection_contents WHERE collection_id = ? AND content_id = ?",
                            params![collection_id, content_id],
                        )?;
                        connection.execute(
                            "DELETE FROM contents WHERE id = ? \
                             AND NOT EXISTS (SELECT 1 FROM collection_contents WHERE content_id = ?)",
                            params![content_id, content_id],
                        )?;
                    } else {
                        connection.execute(
                            "UPDATE collection_contents SET is_reference = 0 \
                             WHERE collection_id = ? AND content_id = ?",
                            params![collection_id, content_id],
                        )?;
                    }
                }
            }
            continue;
        }

        for content in &reference.contents {
            if content.deleted {
                continue;
            }
            let kind = ContentKind::parse(&content.kind).unwrap_or(ContentKind::Word);
            let display = content.text.trim();
            if display.is_empty() {
                continue;
            }
            let hash = text_hash(display);
            let lemma = kind.is_lexical().then(|| display.to_lowercase());
            let meta_json = if content.meta.is_null() {
                "{}".to_string()
            } else {
                serde_json::to_string(&content.meta).unwrap_or_else(|_| "{}".to_string())
            };
            let existing_id: Option<i64> = connection
                .query_row(
                    "SELECT id FROM contents WHERE uid = ?",
                    [&content.uid],
                    |row| row.get(0),
                )
                .optional()?;
            let content_id = if let Some(content_id) = existing_id {
                connection.execute(
                    "UPDATE contents SET kind = ?, text = ?, lemma = ?, text_hash = ?, \
                     translation = ?, meta = ?, updated_at = ? WHERE id = ?",
                    params![
                        kind.as_str(),
                        display,
                        lemma,
                        &hash,
                        content.translation,
                        &meta_json,
                        &content.updated_at,
                        content_id,
                    ],
                )?;
                content_id
            } else {
                connection.execute(
                    r#"
                    INSERT INTO contents (
                        uid, kind, text, lemma, text_hash, translation,
                        practice_count, last_practiced_at, best_accuracy, meta, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?)
                    "#,
                    params![
                        &content.uid,
                        kind.as_str(),
                        display,
                        lemma,
                        &hash,
                        content.translation,
                        &meta_json,
                        &content.created_at,
                        &content.updated_at,
                    ],
                )?;
                connection.last_insert_rowid()
            };
            clear_pending(connection, "content", &content.uid)?;
            connection.execute(
                "INSERT INTO collection_contents \
                 (collection_id, content_id, text_hash, is_reference, created_at) \
                 VALUES (?, ?, ?, 1, ?) \
                 ON CONFLICT(collection_id, content_id) DO UPDATE SET \
                 text_hash = excluded.text_hash, is_reference = 1",
                params![collection_id, content_id, &hash, &content.created_at],
            )?;
            updated_contents += 1;
        }

        let linked_rows: Vec<(i64, String)> = {
            let mut statement = connection.prepare(
                "SELECT c.id, c.uid FROM collection_contents cc \
                 JOIN contents c ON c.id = cc.content_id \
                 WHERE cc.collection_id = ? AND cc.is_reference = 1",
            )?;
            statement
                .query_map([collection_id], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        for (content_id, uid) in linked_rows {
            if active_uids.contains(uid.as_str()) {
                continue;
            }
            connection.execute(
                "DELETE FROM collection_contents WHERE collection_id = ? AND content_id = ?",
                params![collection_id, content_id],
            )?;
            connection.execute(
                "DELETE FROM contents WHERE id = ? \
                 AND NOT EXISTS (SELECT 1 FROM collection_contents WHERE content_id = ?)",
                params![content_id, content_id],
            )?;
        }
    }
    Ok((collections.len(), updated_contents))
}

pub(super) fn build_progress_record(
    connection: &Connection,
    content_uid: &str,
) -> Result<Option<SyncProgress>, StorageError> {
    let row = connection
        .query_row(
            "SELECT c.id, c.practice_count, c.last_practiced_at, c.best_accuracy, \
                    c.progress_updated_at, c.updated_at, \
                    card.card_json, card.due, card.state, card.reps, card.lapses, card.last_review \
             FROM contents c LEFT JOIN content_cards card ON card.content_id = c.id \
             WHERE c.uid = ?",
            [content_uid],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<f64>>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<i64>>(8)?,
                    row.get::<_, Option<i64>>(9)?,
                    row.get::<_, Option<i64>>(10)?,
                    row.get::<_, Option<String>>(11)?,
                ))
            },
        )
        .optional()?;
    let Some((
        _id,
        practice_count,
        last_practiced_at,
        best_accuracy,
        progress_updated_at,
        updated_at,
        card_json,
        card_due,
        card_state,
        card_reps,
        card_lapses,
        card_last_review,
    )) = row
    else {
        return Ok(None);
    };
    let updated_at = if progress_updated_at.is_empty() {
        updated_at
    } else {
        progress_updated_at
    };
    let card = match (card_due, card_state) {
        (Some(due), Some(state)) => {
            let card_json_value: Value = card_json
                .as_deref()
                .and_then(|value| serde_json::from_str(value).ok())
                .unwrap_or(Value::Null);
            Some(SyncProgressCard {
                card_json: card_json_value,
                due,
                state,
                reps: card_reps.unwrap_or(0),
                lapses: card_lapses.unwrap_or(0),
                last_review: card_last_review,
            })
        }
        _ => None,
    };
    Ok(Some(SyncProgress {
        content_uid: content_uid.to_string(),
        practice_count,
        last_practiced_at,
        best_accuracy,
        card,
        updated_at,
    }))
}

pub(super) fn build_review_record(
    connection: &Connection,
    review_uid: &str,
) -> Result<Option<SyncReview>, StorageError> {
    let row = connection
        .query_row(
            "SELECT r.uid, c.uid, r.rating, r.review_json, r.reviewed_at \
             FROM reviews r JOIN contents c ON c.id = r.content_id WHERE r.uid = ?",
            [review_uid],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            },
        )
        .optional()?;
    Ok(row.map(
        |(uid, content_uid, rating, review_json, reviewed_at)| SyncReview {
            uid,
            content_uid,
            rating,
            review_json: serde_json::from_str(&review_json).unwrap_or(Value::Null),
            reviewed_at,
        },
    ))
}

fn apply_remote_progress(
    connection: &Connection,
    progress: &SyncProgress,
) -> Result<(), StorageError> {
    let local: Option<(i64, String)> = connection
        .query_row(
            "SELECT id, progress_updated_at FROM contents WHERE uid = ?",
            [&progress.content_uid],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((content_id, local_updated_at)) = local else {
        return Ok(());
    };
    if timestamp_newer(&local_updated_at, &progress.updated_at) {
        enqueue_outbox(connection, "progress", &progress.content_uid, &local_updated_at)?;
        return Ok(());
    }
    connection.execute(
        "UPDATE contents SET practice_count = ?, last_practiced_at = ?, best_accuracy = ?, \
         progress_updated_at = ? WHERE id = ?",
        params![
            progress.practice_count,
            progress.last_practiced_at,
            progress.best_accuracy,
            &progress.updated_at,
            content_id,
        ],
    )?;
    if let Some(card) = &progress.card {
        let card_json = if card.card_json.is_null() {
            "{}".to_string()
        } else {
            serde_json::to_string(&card.card_json).unwrap_or_else(|_| "{}".to_string())
        };
        connection.execute(
            "INSERT INTO content_cards \
             (content_id, card_json, due, state, reps, lapses, last_review, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT(content_id) DO UPDATE SET \
             card_json = excluded.card_json, due = excluded.due, state = excluded.state, \
             reps = excluded.reps, lapses = excluded.lapses, last_review = excluded.last_review, \
             updated_at = excluded.updated_at",
            params![
                content_id,
                &card_json,
                &card.due,
                card.state,
                card.reps,
                card.lapses,
                card.last_review,
                &progress.updated_at,
                &progress.updated_at,
            ],
        )?;
    } else {
        connection.execute(
            "DELETE FROM content_cards WHERE content_id = ?",
            [content_id],
        )?;
    }
    clear_pending(connection, "progress", &progress.content_uid)?;
    Ok(())
}

fn apply_remote_review(connection: &Connection, review: &SyncReview) -> Result<(), StorageError> {
    let content_id: Option<i64> = connection
        .query_row(
            "SELECT id FROM contents WHERE uid = ?",
            [&review.content_uid],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(content_id) = content_id {
        let review_json = if review.review_json.is_null() {
            "{}".to_string()
        } else {
            serde_json::to_string(&review.review_json).unwrap_or_else(|_| "{}".to_string())
        };
        connection.execute(
            "INSERT INTO reviews (uid, content_id, rating, review_json, reviewed_at) \
             SELECT ?, ?, ?, ?, ? \
             WHERE NOT EXISTS (SELECT 1 FROM reviews WHERE uid = ?)",
            params![
                &review.uid,
                content_id,
                review.rating,
                &review_json,
                &review.reviewed_at,
                &review.uid,
            ],
        )?;
    }
    clear_pending(connection, "review", &review.uid)?;
    Ok(())
}

impl Storage {
    pub fn count_sync_outbox(&self) -> Result<usize, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let count: i64 = connection.query_row("SELECT COUNT(*) FROM outbox", [], |row| row.get(0))?;
        Ok(count.max(0) as usize)
    }

    #[allow(dead_code)]
    pub fn export_sync(&self) -> Result<SyncExport, StorageError> {
        self.export_sync_batch(usize::MAX, usize::MAX)
    }

    pub fn export_sync_batch(
        &self,
        max_collections: usize,
        max_contents: usize,
    ) -> Result<SyncExport, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let cursor = get_sync_cursor(&connection)?;
        let rows: Vec<(i64, String, String)> = {
            let mut statement = connection.prepare(
                "SELECT id, entity_type, entity_uid FROM outbox ORDER BY id ASC",
            )?;
            statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut max_outbox_id = 0;
        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut changes = crate::sync::SyncChanges::default();
        for (row_id, entity_type, entity_uid) in rows {
            let key = (entity_type.clone(), entity_uid.clone());
            if seen.contains(&key) {
                max_outbox_id = row_id;
                continue;
            }
            if entity_type == "collection" && changes.collections.len() >= max_collections {
                break;
            }
            if matches!(entity_type.as_str(), "content" | "progress" | "review")
                && changes.contents.len() + changes.progress.len() + changes.reviews.len()
                    >= max_contents
            {
                break;
            }
            seen.insert(key);
            max_outbox_id = row_id;

            if entity_type == "collection" && is_reference_collection(&connection, &entity_uid)? {
                continue;
            }
            if entity_type == "collection" && !collection_sync_enabled(&connection, &entity_uid)? {
                continue;
            }
            if entity_type == "content" && is_reference_content(&connection, &entity_uid)? {
                continue;
            }
            if matches!(entity_type.as_str(), "content" | "progress" | "review")
                && !content_sync_enabled(&connection, &entity_uid)?
            {
                continue;
            }
            if let Some(payload) =
                tombstone_record(&connection, &entity_type, &entity_uid)?
            {
                match entity_type.as_str() {
                    "collection" => {
                        if let Ok(record) = serde_json::from_str::<SyncCollection>(&payload) {
                            changes.collections.push(record);
                        }
                    }
                    "content" => {
                        if let Ok(record) = serde_json::from_str::<SyncContent>(&payload) {
                            changes.contents.push(record);
                        }
                    }
                    _ => {}
                }
                continue;
            }
            match entity_type.as_str() {
                "collection" => {
                    if let Some(record) = build_collection_record(&connection, &entity_uid)? {
                        changes.collections.push(record);
                    }
                }
                "content" => {
                    if let Some(record) =
                        build_content_record_for_uid(&connection, &entity_uid, None)?
                    {
                        changes.contents.push(record);
                    }
                }
                "progress" => {
                    if let Some(record) = build_progress_record(&connection, &entity_uid)? {
                        changes.progress.push(record);
                    }
                }
                "review" => {
                    if let Some(record) = build_review_record(&connection, &entity_uid)? {
                        changes.reviews.push(record);
                    }
                }
                _ => {}
            }
        }
        Ok(SyncExport {
            cursor,
            max_outbox_id,
            changes,
        })
    }

    pub fn list_sync_references(&self) -> Result<Vec<SyncReferenceRequest>, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let mut statement = connection.prepare(
            "SELECT source_collection_id, MIN(source_revision) \
             FROM collections WHERE source_collection_id <> '' AND sync_enabled <> 0 \
             GROUP BY source_collection_id ORDER BY source_collection_id ASC",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(SyncReferenceRequest {
                collection_id: row.get(0)?,
                revision: row.get(1)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn list_reference_forks(&self) -> Result<Vec<SyncReferenceFork>, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let fork_collections: Vec<(i64, String)> = {
            let mut statement = connection.prepare(
                "SELECT id, uid FROM collections \
                 WHERE fork_mode = 'reference' AND source_collection_id <> '' \
                   AND sync_enabled <> 0 \
                 ORDER BY id ASC",
            )?;
            statement
                .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))?
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut forks = Vec::with_capacity(fork_collections.len());
        for (collection_id, collection_uid) in fork_collections {
            let baselines: Vec<(String, String, String)> = {
                let mut statement = connection.prepare(
                    "SELECT local_content_uid, source_content_uid, baseline_hash \
                     FROM reference_baselines WHERE collection_id = ? \
                     ORDER BY local_content_uid ASC",
                )?;
                statement
                    .query_map([collection_id], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    })?
                    .collect::<Result<Vec<_>, _>>()?
            };
            let local_contents: HashSet<String> = {
                let mut statement = connection.prepare(
                    "SELECT c.uid FROM contents c \
                     JOIN collection_contents cc ON cc.content_id = c.id \
                     WHERE cc.collection_id = ?",
                )?;
                statement
                    .query_map([collection_id], |row| row.get::<_, String>(0))?
                    .collect::<Result<HashSet<_>, _>>()?
            };
            let mut overrides = Vec::new();
            for (local_content_uid, source_content_uid, baseline_hash) in baselines {
                if !local_contents.contains(&local_content_uid) {
                    overrides.push(SyncReferenceOverride {
                        source_content_uid,
                        content: None,
                    });
                    continue;
                }
                let row: Option<(
                    String,
                    String,
                    Option<String>,
                    String,
                    String,
                    String,
                )> = connection
                    .query_row(
                        "SELECT kind, text, translation, meta, created_at, updated_at \
                         FROM contents WHERE uid = ?",
                        [&local_content_uid],
                        |row| {
                            Ok((
                                row.get(0)?,
                                row.get(1)?,
                                row.get(2)?,
                                row.get(3)?,
                                row.get(4)?,
                                row.get(5)?,
                            ))
                        },
                    )
                    .optional()?;
                let Some((kind, text, translation, meta_json, created_at, updated_at)) = row
                else {
                    overrides.push(SyncReferenceOverride {
                        source_content_uid,
                        content: None,
                    });
                    continue;
                };
                let fingerprint = content_fingerprint(
                    &kind,
                    &text,
                    translation.as_deref(),
                    &meta_json,
                );
                if fingerprint == baseline_hash {
                    continue;
                }
                let meta: Value = serde_json::from_str(&meta_json).unwrap_or(Value::Null);
                overrides.push(SyncReferenceOverride {
                    source_content_uid,
                    content: Some(SyncContent {
                        uid: local_content_uid,
                        kind,
                        text,
                        translation,
                        meta,
                        collection_uids: vec![],
                        created_at,
                        updated_at,
                        deleted: false,
                    }),
                });
            }
            forks.push(SyncReferenceFork {
                collection_uid,
                overrides,
            });
        }
        Ok(forks)
    }

    pub fn apply_sync_response(
        &self,
        response: SyncResponse,
        max_outbox_id: i64,
    ) -> Result<SyncReport, StorageError> {
        self.initialize()?;
        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;
        let mut pulled_collections = response.changes.collections.len();
        let mut pulled_contents = response.changes.contents.len();
        for collection in &response.changes.collections {
            apply_remote_collection(&transaction, collection)?;
        }
        for content in &response.changes.contents {
            apply_remote_content(&transaction, content)?;
        }
        for progress in &response.changes.progress {
            apply_remote_progress(&transaction, progress)?;
            pulled_contents += 1;
        }
        for review in &response.changes.reviews {
            apply_remote_review(&transaction, review)?;
            pulled_contents += 1;
        }
        for reference in &response.references {
            let (reference_collections, reference_contents) =
                apply_remote_reference(&transaction, reference)?;
            pulled_collections += reference_collections;
            pulled_contents += reference_contents;
        }
        transaction.execute("DELETE FROM outbox WHERE id <= ?", [max_outbox_id])?;
        set_sync_cursor(&transaction, response.cursor)?;
        transaction.commit()?;
        Ok(SyncReport {
            cursor: response.cursor,
            pushed_collections: 0,
            pushed_contents: 0,
            pulled_collections,
            pulled_contents,
            logs: Vec::new(),
        })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::storage::test_support::*;
    use crate::storage::types::{CollectionImport, CollectionImportContent, ContentMeta};
    use crate::sync::SyncChanges;

    fn ts(value: &str) -> String {
        value.to_string()
    }

    #[test]
    fn outbox_export_and_remote_apply_use_stable_uids() {
        let (_dir, storage) = setup();
        let collection = create_collection(&storage, "Deck");
        let word = create_word(&storage, "apple", Some(collection.id));
        assert!(!collection.uid.is_empty());
        assert!(!word.uid.is_empty());
        assert_ne!(collection.uid, collection.id.to_string());

        let export = storage.export_sync().expect("export");
        assert_eq!(export.cursor, 0);
        assert_eq!(export.changes.collections.len(), 1);
        assert_eq!(export.changes.collections[0].uid, collection.uid);
        assert_eq!(export.changes.contents.len(), 1);
        assert_eq!(export.changes.contents[0].uid, word.uid);
        assert_eq!(
            export.changes.contents[0].collection_uids,
            vec![collection.uid.clone()]
        );

        let response = SyncResponse {
            cursor: 20,
            references: vec![],
            changes: SyncChanges {
                collections: vec![SyncCollection {
                    uid: "remote-collection".to_string(),
                    name: "Cloud Deck".to_string(),
                    color: "#111111".to_string(),
                    fork_mode: String::new(),
                    source_collection_id: String::new(),
                    created_at: ts("2026-12-24T00:00:00.000Z"),
                    updated_at: ts("2026-12-24T00:00:00.000Z"),
                    deleted: false,
                }],
                contents: vec![SyncContent {
                    uid: "remote-word".to_string(),
                    kind: "word".to_string(),
                    text: "banana".to_string(),
                    translation: Some("香蕉".to_string()),
                    meta: json!({ "senses": [] }),
                    collection_uids: vec!["remote-collection".to_string()],
                    created_at: ts("2026-12-24T00:00:00.000Z"),
                    updated_at: ts("2026-12-24T00:00:00.000Z"),
                    deleted: false,
                }],
                progress: vec![],
                reviews: vec![],
            },
        };
        let report = storage
            .apply_sync_response(response, export.max_outbox_id)
            .expect("apply");
        assert_eq!(report.cursor, 20);
        assert_eq!(report.pulled_collections, 1);
        assert_eq!(report.pulled_contents, 1);

        let remote_collection = storage
            .get_collection_by_uid("remote-collection")
            .expect("collection lookup")
            .expect("remote collection");
        assert_eq!(remote_collection.name, "Cloud Deck");
        let remote_word = storage
            .list_contents(Some("banana"), None, None, 10)
            .expect("list")
            .into_iter()
            .next()
            .expect("remote word");
        assert_eq!(remote_word.uid, "remote-word");
        assert_eq!(remote_word.translation.as_deref(), Some("香蕉"));
        assert_eq!(remote_word.collections[0].uid, "remote-collection");

        let after_apply = storage.export_sync().expect("export after apply");
        assert_eq!(after_apply.cursor, 20);
        assert!(after_apply.changes.collections.is_empty());
        assert!(after_apply.changes.contents.is_empty());
    }

    #[test]
    fn progress_and_reviews_round_trip_through_sync() {
        let (_source_dir, source) = setup();
        let word = create_word(&source, "apple", None);
        let practised = source
            .record_practice(word.id, Some(0.8), None)
            .expect("practice")
            .expect("record");
        assert_eq!(practised.practice_count, 1);
        let reviewed = source
            .create_content_review(word.id, 3)
            .expect("review")
            .expect("record");
        assert!(reviewed.card.is_some());

        let export = source.export_sync().expect("export");
        assert_eq!(export.changes.progress.len(), 1);
        let progress = &export.changes.progress[0];
        assert_eq!(progress.content_uid, word.uid);
        assert_eq!(progress.practice_count, 1);
        assert_eq!(progress.best_accuracy, Some(0.8));
        assert!(progress.card.is_some());
        assert_eq!(export.changes.reviews.len(), 1);
        let review = &export.changes.reviews[0];
        assert!(!review.uid.is_empty());
        assert_eq!(review.content_uid, word.uid);
        assert_eq!(review.rating, 3);

        let (_target_dir, target) = setup();
        let report = target
            .apply_sync_response(
                SyncResponse {
                    cursor: 9,
                    references: vec![],
                    changes: SyncChanges {
                        collections: export.changes.collections.clone(),
                        contents: export.changes.contents.clone(),
                        progress: export.changes.progress.clone(),
                        reviews: export.changes.reviews.clone(),
                    },
                },
                0,
            )
            .expect("apply remote progress");
        assert_eq!(report.cursor, 9);

        let pulled = target
            .list_contents(Some("apple"), None, None, 10)
            .expect("list")
            .into_iter()
            .next()
            .expect("pulled word");
        assert_eq!(pulled.practice_count, 1);
        assert_eq!(pulled.best_accuracy, Some(0.8));
        let card = pulled.card.as_ref().expect("pulled card");
        assert_eq!(card.reps, 1);
        assert_eq!(card.state, "learning");
        let pulled_content = target
            .get_content(pulled.id)
            .expect("get content")
            .expect("content");
        assert_eq!(
            pulled_content.reviews.as_ref().map(Vec::len),
            Some(1)
        );
        let pending = target.export_sync().expect("target export");
        assert!(pending.changes.progress.is_empty());
        assert!(pending.changes.reviews.is_empty());
    }

    #[test]
    fn remote_reference_updates_collection_without_touching_outbox() {
        let (_dir, storage) = setup();
        let imported = storage
            .import_collection(&CollectionImport {
                collection_id: "dcol_remote".to_string(),
                revision: 1,
                name: "Deck".to_string(),
                color: "#3d8bff".to_string(),
                local_origin: false,
                contents: vec![CollectionImportContent {
                    uid: "ct_old".to_string(),
                    kind: ContentKind::Word,
                    text: "apple".to_string(),
                    translation: Some("苹果".to_string()),
                    meta: ContentMeta::default(),
                }],
            })
            .expect("import");
        assert_eq!(imported.word_count, 1);
        assert_eq!(imported.fork_mode, "reference");
        assert!(!imported.sync_enabled);
        let before_enable = storage.export_sync().expect("export before enable");
        assert!(before_enable.changes.collections.is_empty());
        assert!(before_enable.changes.contents.is_empty());
        assert!(storage.list_sync_references().expect("refs").is_empty());

        let enabled = storage
            .enable_collection_sync(imported.id)
            .expect("enable")
            .expect("collection");
        assert!(enabled.sync_enabled);
        let imported_export = storage.export_sync().expect("export import");
        assert_eq!(imported_export.changes.collections.len(), 1);
        assert!(imported_export.changes.contents.is_empty());
        let references = storage.list_sync_references().expect("references");
        assert_eq!(references.len(), 1);
        assert_eq!(references[0].collection_id, "dcol_remote");
        assert_eq!(references[0].revision, 1);

        let response = SyncResponse {
            cursor: 7,
            changes: SyncChanges::default(),
            references: vec![SyncReference {
                collection_id: "dcol_remote".to_string(),
                name: "Deck v2".to_string(),
                color: "#22c55e".to_string(),
                revision: 5,
                contents: vec![SyncContent {
                    uid: "ct_new".to_string(),
                    kind: "word".to_string(),
                    text: "pear".to_string(),
                    translation: Some("梨".to_string()),
                    meta: json!({ "senses": [] }),
                    collection_uids: vec![],
                    created_at: ts("2026-12-25T00:00:00.000Z"),
                    updated_at: ts("2026-12-25T00:00:00.000Z"),
                    deleted: false,
                }],
                active_uids: vec!["ct_new".to_string()],
            }],
        };
        let report = storage
            .apply_sync_response(response, imported_export.max_outbox_id)
            .expect("apply reference");
        assert_eq!(report.cursor, 7);
        assert_eq!(report.pulled_collections, 1);
        assert_eq!(report.pulled_contents, 1);

        let collection = storage
            .get_collection(imported.id)
            .expect("lookup")
            .expect("collection");
        assert_eq!(collection.name, "Deck v2");
        assert_eq!(collection.color, "#22c55e");
        let contents = storage
            .list_contents(None, Some(imported.id), None, 50)
            .expect("list");
        assert_eq!(contents.len(), 1);
        assert_ne!(contents[0].uid, "ct_new");
        assert_eq!(contents[0].text, "pear");
        let references = storage.list_sync_references().expect("references");
        assert_eq!(references[0].revision, 5);

        let export = storage.export_sync().expect("export");
        assert!(export.changes.collections.is_empty());
        assert!(export.changes.contents.is_empty());
    }

    #[test]
    fn local_delete_creates_tombstone_and_remote_delete_removes_local_rows() {
        let (_dir, storage) = setup();
        let collection = create_collection(&storage, "Deck");
        let word = create_word(&storage, "apple", Some(collection.id));
        storage.delete_content(word.id).expect("delete word");

        let export = storage.export_sync().expect("export");
        let deleted = export
            .changes
            .contents
            .iter()
            .find(|item| item.uid == word.uid)
            .expect("word tombstone");
        assert!(deleted.deleted);

        // Remote deletion removes local data after it has been pushed.
        let _ = storage
            .apply_sync_response(
                SyncResponse {
                    cursor: 5,
                    references: vec![],
                    changes: SyncChanges::default(),
                },
                export.max_outbox_id,
            )
            .expect("ack outbox");
        let cleanup = storage.export_sync().expect("export pending");
        let response = SyncResponse {
            cursor: 6,
            references: vec![],
            changes: SyncChanges {
                collections: vec![SyncCollection {
                    uid: collection.uid.clone(),
                    name: String::new(),
                    color: String::new(),
                    fork_mode: String::new(),
                    source_collection_id: String::new(),
                    created_at: ts("2030-01-01T00:00:00.000Z"),
                    updated_at: ts("2030-01-01T00:00:00.000Z"),
                    deleted: true,
                }],
                contents: vec![],
                progress: vec![],
                reviews: vec![],
            },
        };
        storage
            .apply_sync_response(response, cleanup.max_outbox_id)
            .expect("apply remote delete");
        assert!(
            storage
                .get_collection_by_uid(&collection.uid)
                .expect("lookup")
                .is_none()
        );
    }

    #[test]
    fn conflicts_use_last_write_wins_by_updated_at() {
        let (_dir, storage) = setup();
        let collection = create_collection(&storage, "Deck");
        storage
            .update_collection(collection.id, "Local Newer", None)
            .expect("local update");
        let export = storage.export_sync().expect("export");
        let response = SyncResponse {
            cursor: 10,
            references: vec![],
            changes: SyncChanges {
                collections: vec![SyncCollection {
                    uid: collection.uid.clone(),
                    name: "Remote Older".to_string(),
                    color: "#000000".to_string(),
                    fork_mode: String::new(),
                    source_collection_id: String::new(),
                    created_at: ts("2000-01-01T00:00:00.000Z"),
                    updated_at: ts("2000-01-01T00:00:00.000Z"),
                    deleted: false,
                }],
                contents: vec![],
                progress: vec![],
                reviews: vec![],
            },
        };
        storage
            .apply_sync_response(response, export.max_outbox_id)
            .expect("apply older remote");
        let kept = storage
            .get_collection_by_uid(&collection.uid)
            .expect("lookup")
            .expect("kept");
        assert_eq!(kept.name, "Local Newer");
        let pending = storage.export_sync().expect("pending local winner");
        assert!(
            pending
                .changes
                .collections
                .iter()
                .any(|item| item.uid == collection.uid && item.name == "Local Newer")
        );

        let ack_export = storage.export_sync().expect("export");
        let response = SyncResponse {
            cursor: 11,
            references: vec![],
            changes: SyncChanges {
                collections: vec![SyncCollection {
                    uid: collection.uid.clone(),
                    name: "Remote Newer".to_string(),
                    color: "#222222".to_string(),
                    fork_mode: String::new(),
                    source_collection_id: String::new(),
                    created_at: ts("2026-12-24T00:00:00.000Z"),
                    updated_at: ts("2099-01-01T00:00:00.000Z"),
                    deleted: false,
                }],
                contents: vec![],
                progress: vec![],
                reviews: vec![],
            },
        };
        storage
            .apply_sync_response(response, ack_export.max_outbox_id)
            .expect("apply newer remote");
        let updated = storage
            .get_collection_by_uid(&collection.uid)
            .expect("lookup")
            .expect("updated");
        assert_eq!(updated.name, "Remote Newer");
        assert_eq!(updated.color, "#222222");
    }
}
