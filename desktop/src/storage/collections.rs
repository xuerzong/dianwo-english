use rusqlite::Row;
use uuid::Uuid;

use super::sync::{
    build_collection_record, build_content_record_by_id, enqueue_outbox, save_tombstone,
};
use super::types::*;
use super::{Storage, StorageError};
use crate::util::now_iso;

pub(super) const COLLECTION_SELECT: &str = r#"
    SELECT c.id, c.uid, c.name, c.color, c.source_collection_id, c.source_revision,
           c.fork_mode, c.sync_enabled, c.created_at, c.updated_at,
           (SELECT COUNT(*) FROM collection_contents cc
            JOIN contents ct ON ct.id = cc.content_id
            WHERE cc.collection_id = c.id AND ct.kind = 'sentence') AS sentence_count,
           (SELECT COUNT(*) FROM collection_contents cc
            JOIN contents ct ON ct.id = cc.content_id
            WHERE cc.collection_id = c.id AND ct.kind IN ('word', 'phrase')) AS word_count
    FROM collections c
"#;

fn collection_from_row(row: &Row<'_>) -> rusqlite::Result<Collection> {
    Ok(Collection {
        id: row.get("id")?,
        uid: row.get("uid")?,
        name: row.get("name")?,
        color: row.get("color")?,
        source_collection_id: row.get("source_collection_id")?,
        source_revision: row.get("source_revision")?,
        fork_mode: row.get("fork_mode")?,
        sync_enabled: row.get::<_, i64>("sync_enabled")? != 0,
        sentence_count: row.get("sentence_count")?,
        word_count: row.get("word_count")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

impl Storage {
    pub fn list_collections(&self) -> Result<Vec<Collection>, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let sql = format!("{COLLECTION_SELECT} ORDER BY c.name COLLATE NOCASE");
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map([], collection_from_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn get_collection(&self, collection_id: i64) -> Result<Option<Collection>, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let sql = format!("{COLLECTION_SELECT} WHERE c.id = ?");
        let mut statement = connection.prepare(&sql)?;
        let mut rows = statement.query_map([collection_id], collection_from_row)?;
        match rows.next() {
            Some(row) => Ok(Some(row?)),
            None => Ok(None),
        }
    }

    pub fn get_collection_by_uid(&self, uid: &str) -> Result<Option<Collection>, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let sql = format!("{COLLECTION_SELECT} WHERE c.uid = ?");
        let mut statement = connection.prepare(&sql)?;
        let mut rows = statement.query_map([uid], collection_from_row)?;
        match rows.next() {
            Some(row) => Ok(Some(row?)),
            None => Ok(None),
        }
    }

    pub fn create_collection(&self, name: &str, color: &str) -> Result<Collection, StorageError> {
        self.initialize()?;
        let now = now_iso();
        let uid = Uuid::new_v4().to_string();
        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;
        let result = transaction.execute(
            "INSERT INTO collections (uid, name, color, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?)",
            (uid.as_str(), name, color, &now, &now),
        );
        match result {
            Ok(_) => {}
            Err(rusqlite::Error::SqliteFailure(error, _))
                if error.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                return Err(StorageError::CollectionNameTaken(name.to_string()));
            }
            Err(error) => return Err(error.into()),
        }
        let id = transaction.last_insert_rowid();
        enqueue_outbox(&transaction, "collection", &uid, &now)?;
        transaction.commit()?;
        self.get_collection(id)?
            .ok_or_else(|| StorageError::Invalid("集合创建后无法读取。".to_string()))
    }

    pub fn update_collection(
        &self,
        collection_id: i64,
        name: &str,
        color: Option<&str>,
    ) -> Result<Option<Collection>, StorageError> {
        let current = match self.get_collection(collection_id)? {
            Some(value) => value,
            None => return Ok(None),
        };
        if current.fork_mode == "snapshot" {
            return Err(StorageError::ReadOnly(
                "公共集合为只读，请先复制为我的集合。".to_string(),
            ));
        }
        let next_color = color
            .filter(|value| !value.is_empty())
            .unwrap_or(&current.color);
        let now = now_iso();
        let connection = self.connect()?;
        let result = connection.execute(
            "UPDATE collections SET name = ?, color = ?, updated_at = ? WHERE id = ?",
            (name, next_color, &now, collection_id),
        );
        match result {
            Ok(_) => {}
            Err(rusqlite::Error::SqliteFailure(error, _))
                if error.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                return Err(StorageError::CollectionNameTaken(name.to_string()));
            }
            Err(error) => return Err(error.into()),
        }
        if current.sync_enabled {
            enqueue_outbox(&connection, "collection", &current.uid, &now)?;
        }
        self.get_collection(collection_id)
    }

    pub fn delete_collection(&self, collection_id: i64) -> Result<bool, StorageError> {
        self.initialize()?;
        let sync_enabled = match self.get_collection(collection_id)? {
            Some(current) => {
                if current.fork_mode == "snapshot" {
                    return Err(StorageError::ReadOnly(
                        "公共集合为只读，请先复制为我的集合。".to_string(),
                    ));
                }
                current.sync_enabled
            }
            None => true,
        };
        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;
        let uid: Option<String> = transaction
            .query_row(
                "SELECT uid FROM collections WHERE id = ?",
                [collection_id],
                |row| row.get(0),
            )
            .ok();
        let Some(uid) = uid else {
            return Ok(false);
        };
        let now = now_iso();
        if sync_enabled {
            if let Some(mut record) = build_collection_record(&transaction, &uid)? {
                record.deleted = true;
                record.updated_at = now.clone();
                let payload = serde_json::to_string(&record)
                    .map_err(|error| StorageError::Invalid(format!("序列化失败：{error}")))?;
                save_tombstone(&transaction, "collection", &uid, &payload, &now)?;
                enqueue_outbox(&transaction, "collection", &uid, &now)?;
            }
        }
        let exclusive_ids: Vec<i64> = {
            let mut statement = transaction.prepare(
                "SELECT cc.content_id FROM collection_contents cc \
                 WHERE cc.collection_id = ? \
                   AND NOT EXISTS (SELECT 1 FROM collection_contents other \
                                   WHERE other.content_id = cc.content_id \
                                     AND other.collection_id != ?)",
            )?;
            statement
                .query_map([collection_id, collection_id], |row| row.get(0))?
                .collect::<Result<Vec<_>, _>>()?
        };
        if sync_enabled {
            for content_id in &exclusive_ids {
                if let Some(mut record) =
                    build_content_record_by_id(&transaction, *content_id, Some(collection_id))?
                {
                    record.deleted = true;
                    record.updated_at = now.clone();
                    let payload = serde_json::to_string(&record)
                        .map_err(|error| StorageError::Invalid(format!("序列化失败：{error}")))?;
                    save_tombstone(&transaction, "content", &record.uid, &payload, &now)?;
                    enqueue_outbox(&transaction, "content", &record.uid, &now)?;
                }
            }
        }
        transaction.execute(
            "DELETE FROM contents WHERE id IN (
                SELECT cc.content_id
                FROM collection_contents cc
                WHERE cc.collection_id = ?
                  AND NOT EXISTS (
                      SELECT 1 FROM collection_contents other
                      WHERE other.content_id = cc.content_id
                        AND other.collection_id != ?
                  )
            )",
            [collection_id, collection_id],
        )?;
        let changed =
            transaction.execute("DELETE FROM collections WHERE id = ?", [collection_id])?;
        transaction.commit()?;
        Ok(changed > 0)
    }

    pub fn enable_collection_sync(
        &self,
        collection_id: i64,
    ) -> Result<Option<Collection>, StorageError> {
        self.initialize()?;
        let Some(current) = self.get_collection(collection_id)? else {
            return Ok(None);
        };
        if current.sync_enabled {
            return Ok(Some(current));
        }
        let now = now_iso();
        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;
        transaction.execute(
            "UPDATE collections SET sync_enabled = 1, updated_at = ? WHERE id = ?",
            (&now, collection_id),
        )?;
        enqueue_outbox(&transaction, "collection", &current.uid, &now)?;
        if current.fork_mode != "reference" {
            let content_uids: Vec<String> = {
                let mut statement = transaction.prepare(
                    "SELECT c.uid FROM collection_contents cc \
                     JOIN contents c ON c.id = cc.content_id \
                     WHERE cc.collection_id = ? ORDER BY c.id ASC",
                )?;
                statement
                    .query_map([collection_id], |row| row.get(0))?
                    .collect::<Result<Vec<_>, _>>()?
            };
            for uid in content_uids {
                enqueue_outbox(&transaction, "content", &uid, &now)?;
            }
            let progress_uids: Vec<String> = {
                let mut statement = transaction.prepare(
                    "SELECT c.uid FROM collection_contents cc \
                     JOIN contents c ON c.id = cc.content_id \
                     WHERE cc.collection_id = ? AND c.progress_updated_at <> '' \
                     ORDER BY c.id ASC",
                )?;
                statement
                    .query_map([collection_id], |row| row.get(0))?
                    .collect::<Result<Vec<_>, _>>()?
            };
            for uid in progress_uids {
                enqueue_outbox(&transaction, "progress", &uid, &now)?;
            }
            let review_uids: Vec<String> = {
                let mut statement = transaction.prepare(
                    "SELECT r.uid FROM reviews r \
                     JOIN collection_contents cc ON cc.content_id = r.content_id \
                     WHERE cc.collection_id = ? \
                     ORDER BY r.id ASC",
                )?;
                statement
                    .query_map([collection_id], |row| row.get(0))?
                    .collect::<Result<Vec<_>, _>>()?
            };
            for uid in review_uids {
                if !uid.is_empty() {
                    enqueue_outbox(&transaction, "review", &uid, &now)?;
                }
            }
        }
        transaction.commit()?;
        self.get_collection(collection_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::*;
    use crate::storage::types::ContentKind;
    use crate::storage::{ContentPatch, NewContent};

    #[test]
    fn collection_crud_and_content_assignment() {
        let (dir, storage) = setup();
        let collection = storage
            .create_collection("Daily English", "#3d8bff")
            .expect("create collection");
        assert_eq!(collection.sentence_count, 0);
        assert_eq!(collection.color, "#3d8bff");

        let duplicate = storage.create_collection("daily english", "#3d8bff");
        assert!(matches!(
            duplicate,
            Err(StorageError::CollectionNameTaken(_))
        ));

        let meta = crate::storage::types::ContentMeta {
            chunks: vec![chunk()],
            units: vec![unit()],
            ..Default::default()
        };
        let created = storage
            .create_content(NewContent {
                kind: ContentKind::Sentence,
                text: "I like apples.",
                translation: Some("我喜欢苹果。"),
                collection_ids: &[collection.id],
                meta: &meta,
            })
            .expect("create sentence");
        assert_eq!(
            created
                .collections
                .iter()
                .map(|collection| collection.id)
                .collect::<Vec<_>>(),
            vec![collection.id]
        );
        assert_eq!(
            storage.list_collections().expect("list")[0].sentence_count,
            1
        );

        let moved = storage
            .update_content(
                created.id,
                ContentPatch {
                    collection_ids: Some(vec![]),
                    ..Default::default()
                },
            )
            .expect("update")
            .expect("record");
        assert!(moved.collections.is_empty());
        storage
            .update_content(
                created.id,
                ContentPatch {
                    collection_ids: Some(vec![collection.id]),
                    ..Default::default()
                },
            )
            .expect("update");

        let renamed = storage
            .update_collection(collection.id, "口语", Some("#22c55e"))
            .expect("rename")
            .expect("record");
        assert_eq!(renamed.name, "口语");
        assert_eq!(renamed.color, "#22c55e");
        let renamed_again = storage
            .update_collection(collection.id, "口语 2", None)
            .expect("rename")
            .expect("record");
        assert_eq!(renamed_again.color, "#22c55e");

        let second = create_collection(&storage, "Another");
        let conflict = storage.update_collection(second.id, "口语 2", None);
        assert!(matches!(
            conflict,
            Err(StorageError::CollectionNameTaken(_))
        ));
        let shared_word = create_word(&storage, "shared", Some(collection.id));
        storage
            .update_content(
                shared_word.id,
                ContentPatch {
                    collection_ids: Some(vec![collection.id, second.id]),
                    ..Default::default()
                },
            )
            .expect("share word")
            .expect("record");
        storage
            .create_content_review(created.id, 3)
            .expect("review");
        storage
            .create_content_review(shared_word.id, 3)
            .expect("review shared");
        assert!(storage.delete_collection(collection.id).expect("delete"));
        assert!(
            storage
                .get_collection(collection.id)
                .expect("get")
                .is_none()
        );
        assert!(storage.get_content(created.id).expect("get").is_none());
        let remaining = storage
            .get_content(shared_word.id)
            .expect("get")
            .expect("record");
        assert_eq!(
            remaining
                .collections
                .iter()
                .map(|collection| collection.id)
                .collect::<Vec<_>>(),
            vec![second.id]
        );
        let connection = rusqlite::Connection::open(dir.path().join("dianwo.db")).expect("open");
        let review_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM reviews WHERE content_id = ?",
                [created.id],
                |row| row.get(0),
            )
            .expect("review count");
        assert_eq!(review_count, 0);
        let shared_review_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM reviews WHERE content_id = ?",
                [shared_word.id],
                |row| row.get(0),
            )
            .expect("shared review count");
        assert_eq!(shared_review_count, 1);
    }

    #[test]
    fn duplicate_cards_in_same_collection_are_rejected() {
        let (_dir, storage) = setup();
        let deck = create_collection(&storage, "Deck");
        let other = create_collection(&storage, "Other");
        let sentence_meta = crate::storage::types::ContentMeta {
            chunks: vec![chunk()],
            units: vec![unit()],
            ..Default::default()
        };
        create_sentence(&storage, "I eat an apple.", Some(deck.id));
        let duplicate = storage.create_content(NewContent {
            kind: ContentKind::Sentence,
            text: "I eat an apple.",
            translation: None,
            collection_ids: &[deck.id],
            meta: &sentence_meta,
        });
        assert!(matches!(
            duplicate,
            Err(StorageError::DuplicateInCollection { .. })
        ));

        let other_sentence = create_sentence(&storage, "I eat an apple.", Some(other.id));
        let move_duplicate = storage.update_content(
            other_sentence.id,
            ContentPatch {
                collection_ids: Some(vec![deck.id]),
                ..Default::default()
            },
        );
        assert!(matches!(
            move_duplicate,
            Err(StorageError::DuplicateInCollection { .. })
        ));
        assert_eq!(
            storage
                .get_content(other_sentence.id)
                .expect("get")
                .map(|record| record
                    .collections
                    .iter()
                    .map(|collection| collection.id)
                    .collect::<Vec<_>>()),
            Some(vec![other.id])
        );

        let word = create_word(&storage, "apple", Some(deck.id));
        assert_eq!(
            word.collections
                .iter()
                .map(|collection| collection.id)
                .collect::<Vec<_>>(),
            vec![deck.id]
        );
        let duplicate_word = storage.create_content(NewContent {
            kind: ContentKind::Word,
            text: "Apple",
            translation: None,
            collection_ids: &[deck.id],
            meta: &crate::storage::types::ContentMeta::default(),
        });
        assert!(matches!(
            duplicate_word,
            Err(StorageError::DuplicateInCollection { .. })
        ));

        let phrase = create_phrase(&storage, "look up", Some(deck.id));
        assert_eq!(phrase.kind, ContentKind::Phrase);
        let duplicate_phrase = storage.create_content(NewContent {
            kind: ContentKind::Phrase,
            text: "look up",
            translation: None,
            collection_ids: &[deck.id],
            meta: &crate::storage::types::ContentMeta::default(),
        });
        assert!(matches!(
            duplicate_phrase,
            Err(StorageError::DuplicateInCollection { .. })
        ));
    }
}
