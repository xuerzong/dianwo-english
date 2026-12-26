use std::collections::HashMap;

use rusqlite::types::Value;
use rusqlite::{Connection, OptionalExtension, Row, params, params_from_iter};
use uuid::Uuid;

use super::hash::text_hash;
use super::sync::{
    build_content_record_by_id, collections_allow_sync, content_sync_allowed, enqueue_outbox,
    save_tombstone,
};
use super::types::*;
use super::{Storage, StorageError, json_text, state_from_card_state};
use crate::util::now_iso;

pub(super) const CONTENT_SELECT: &str = r#"
    SELECT c.id, c.uid, c.kind, c.text, c.lemma, c.text_hash, c.translation,
           c.practice_count, c.last_practiced_at, c.best_accuracy,
           c.meta, c.created_at, c.updated_at,
           card.state AS card_state,
           card.due AS card_due,
           card.reps AS card_reps,
           card.lapses AS card_lapses,
           card.last_review AS card_last_review
    FROM contents c
    LEFT JOIN content_cards card ON card.content_id = c.id
"#;

pub(super) fn content_from_row(row: &Row<'_>) -> rusqlite::Result<Content> {
    let kind_value: String = row.get("kind")?;
    let kind = ContentKind::parse(&kind_value).unwrap_or(ContentKind::Word);
    let meta_json: String = row.get("meta")?;
    let meta = serde_json::from_str::<ContentMeta>(&meta_json).unwrap_or_default();
    let card_state: Option<i64> = row.get("card_state")?;
    let card_due: Option<String> = row.get("card_due")?;
    let card = match (card_state, card_due) {
        (Some(state), Some(due)) => Some(ContentCard {
            state: state_from_card_state(Some(state)),
            due,
            reps: row.get::<_, Option<i64>>("card_reps")?.unwrap_or(0),
            lapses: row.get::<_, Option<i64>>("card_lapses")?.unwrap_or(0),
            last_review: row.get("card_last_review")?,
        }),
        _ => None,
    };
    Ok(Content {
        id: row.get("id")?,
        uid: row.get("uid")?,
        kind,
        collections: Vec::new(),
        text: row.get("text")?,
        lemma: row.get("lemma")?,
        text_hash: row.get("text_hash")?,
        translation: row.get("translation")?,
        practice_count: row.get("practice_count")?,
        last_practiced_at: row.get("last_practiced_at")?,
        best_accuracy: row.get("best_accuracy")?,
        meta,
        card,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        reviews: None,
    })
}

fn load_content_collections(
    connection: &Connection,
    content_ids: &[i64],
) -> Result<HashMap<i64, Vec<ContentCollection>>, StorageError> {
    let mut result: HashMap<i64, Vec<ContentCollection>> = HashMap::new();
    if content_ids.is_empty() {
        return Ok(result);
    }
    let placeholders = vec!["?"; content_ids.len()].join(",");
    let sql = format!(
        "SELECT cc.content_id, col.id, col.uid, col.name, col.color
         FROM collection_contents cc
         JOIN collections col ON col.id = cc.collection_id
         WHERE cc.content_id IN ({placeholders})
         ORDER BY col.name COLLATE NOCASE, col.id ASC"
    );
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map(params_from_iter(content_ids.iter()), |row| {
        Ok((
            row.get::<_, i64>("content_id")?,
            ContentCollection {
                id: row.get("id")?,
                uid: row.get("uid")?,
                name: row.get("name")?,
                color: row.get("color")?,
            },
        ))
    })?;
    for row in rows {
        let (content_id, collection) = row?;
        result.entry(content_id).or_default().push(collection);
    }
    Ok(result)
}

pub(super) fn attach_content_collections(
    connection: &Connection,
    contents: &mut [Content],
) -> Result<(), StorageError> {
    let ids: Vec<i64> = contents.iter().map(|content| content.id).collect();
    let mut grouped = load_content_collections(connection, &ids)?;
    for content in contents {
        content.collections = grouped.remove(&content.id).unwrap_or_default();
    }
    Ok(())
}

pub struct NewContent<'a> {
    pub kind: ContentKind,
    pub text: &'a str,
    pub translation: Option<&'a str>,
    pub collection_ids: &'a [i64],
    pub meta: &'a ContentMeta,
}

#[derive(Default)]
pub struct ContentPatch {
    pub text: Option<String>,
    pub translation: Option<String>,
    pub translation_changed: bool,
    pub collection_ids: Option<Vec<i64>>,
    pub meta: Option<ContentMeta>,
}

impl Storage {
    pub(super) fn load_reviews(
        connection: &Connection,
        content_id: i64,
    ) -> Result<Vec<ContentReview>, StorageError> {
        let mut statement = connection.prepare(
            "SELECT rating, reviewed_at FROM reviews \
             WHERE content_id = ? ORDER BY reviewed_at DESC, id DESC LIMIT 20",
        )?;
        let rows = statement.query_map([content_id], |row| {
            Ok(ContentReview {
                rating: row.get("rating")?,
                reviewed_at: row.get("reviewed_at")?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn get_content(&self, content_id: i64) -> Result<Option<Content>, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let sql = format!("{CONTENT_SELECT} WHERE c.id = ?");
        let mut statement = connection.prepare(&sql)?;
        let mut rows = statement.query_map([content_id], content_from_row)?;
        let mut content = match rows.next() {
            Some(row) => row?,
            None => return Ok(None),
        };
        content.collections = load_content_collections(&connection, &[content.id])?
            .remove(&content.id)
            .unwrap_or_default();
        content.reviews = Some(Self::load_reviews(&connection, content_id)?);
        Ok(Some(content))
    }

    pub fn content_exists_in_collection(
        &self,
        kind: ContentKind,
        text: &str,
        collection_id: i64,
        exclude_id: Option<i64>,
    ) -> Result<bool, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let mut query = "SELECT cc.content_id FROM collection_contents cc \
             JOIN contents c ON c.id = cc.content_id \
             WHERE c.kind = ? AND cc.collection_id = ? AND cc.text_hash = ?"
            .to_string();
        let mut values = vec![
            Value::Text(kind.as_str().to_string()),
            Value::Integer(collection_id),
            Value::Text(text_hash(text)),
        ];
        if let Some(exclude_id) = exclude_id {
            query.push_str(" AND cc.content_id != ?");
            values.push(Value::Integer(exclude_id));
        }
        query.push_str(" LIMIT 1");
        let mut statement = connection.prepare(&query)?;
        let mut rows = statement.query(params_from_iter(values.iter()))?;
        Ok(rows.next()?.is_some())
    }

    pub fn list_contents(
        &self,
        query: Option<&str>,
        collection_id: Option<i64>,
        kind: Option<ContentKind>,
        limit: i64,
    ) -> Result<Vec<Content>, StorageError> {
        self.initialize()?;
        let connection = self.connect()?;
        let mut clauses: Vec<String> = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        if let Some(query) = query.filter(|value| !value.trim().is_empty()) {
            let pattern = format!("%{}%", query.trim().to_lowercase());
            clauses.push(
                "(lower(COALESCE(c.lemma, '')) LIKE ? OR lower(c.text) LIKE ? \
                 OR lower(COALESCE(c.translation, '')) LIKE ?)"
                    .to_string(),
            );
            values.push(Value::Text(pattern.clone()));
            values.push(Value::Text(pattern.clone()));
            values.push(Value::Text(pattern));
        }
        if let Some(collection_id) = collection_id {
            clauses.push(
                "EXISTS (SELECT 1 FROM collection_contents cc                  WHERE cc.content_id = c.id AND cc.collection_id = ?)"
                    .to_string(),
            );
            values.push(Value::Integer(collection_id));
        }
        if let Some(kind) = kind {
            clauses.push("c.kind = ?".to_string());
            values.push(Value::Text(kind.as_str().to_string()));
        }
        let mut sql = CONTENT_SELECT.to_string();
        if !clauses.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&clauses.join(" AND "));
        }
        match kind {
            Some(ContentKind::Sentence) => {
                sql.push_str(" ORDER BY c.id DESC LIMIT ?");
            }
            Some(_) => {
                sql.push_str(
                    " ORDER BY COALESCE(c.lemma, c.text) COLLATE NOCASE ASC, c.id ASC LIMIT ?",
                );
            }
            None => {
                sql.push_str(
                    " ORDER BY CASE WHEN c.kind = 'sentence' THEN 0 ELSE 1 END ASC, \
                     CASE WHEN c.kind = 'sentence' THEN -c.id ELSE 0 END ASC, \
                     COALESCE(c.lemma, c.text) COLLATE NOCASE ASC, c.id ASC LIMIT ?",
                );
            }
        }
        values.push(Value::Integer(limit.clamp(1, 1000)));
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map(params_from_iter(values.iter()), content_from_row)?;
        let mut contents = rows.collect::<Result<Vec<_>, _>>()?;
        attach_content_collections(&connection, &mut contents)?;
        Ok(contents)
    }

    pub fn create_content(&self, new: NewContent<'_>) -> Result<Content, StorageError> {
        self.initialize()?;
        let display = new.text.trim();
        if display.is_empty() {
            return Err(StorageError::Invalid("内容不能为空。".to_string()));
        }
        let now = now_iso();
        let hash = text_hash(display);
        let lemma = new.kind.is_lexical().then(|| display.to_lowercase());
        let meta_json = json_text(new.meta)?;
        let uid = Uuid::new_v4().to_string();
        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;

        for collection_id in new.collection_ids {
            let fork_mode: Option<String> = transaction
                .query_row(
                    "SELECT fork_mode FROM collections WHERE id = ?",
                    [collection_id],
                    |row| row.get(0),
                )
                .optional()?;
            if fork_mode.as_deref() == Some("snapshot") {
                return Err(StorageError::ReadOnly(
                    "公共集合为只读，请先复制为我的集合。".to_string(),
                ));
            }
            let duplicate: Option<i64> = transaction
                .query_row(
                    "SELECT cc.content_id FROM collection_contents cc \
                     JOIN contents c ON c.id = cc.content_id \
                     WHERE c.kind = ? AND cc.collection_id = ? AND cc.text_hash = ? LIMIT 1",
                    (new.kind.as_str(), collection_id, &hash),
                    |row| row.get(0),
                )
                .ok();
            if duplicate.is_some() {
                return Err(StorageError::DuplicateInCollection {
                    kind: new.kind.as_str().to_string(),
                    text: display.to_string(),
                });
            }
        }

        transaction.execute(
            r#"
            INSERT INTO contents (
                uid, kind, text, lemma, text_hash, translation,
                practice_count, last_practiced_at, best_accuracy, meta, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?)
            "#,
            params![
                &uid,
                new.kind.as_str(),
                display,
                lemma,
                &hash,
                new.translation,
                &meta_json,
                &now,
                &now,
            ],
        )?;
        let content_id = transaction.last_insert_rowid();
        for collection_id in new.collection_ids {
            transaction.execute(
                "INSERT OR IGNORE INTO collection_contents \
                 (collection_id, content_id, text_hash, created_at) VALUES (?, ?, ?, ?)",
                params![collection_id, content_id, &hash, &now],
            )?;
        }
        if collections_allow_sync(&transaction, new.collection_ids)? {
            enqueue_outbox(&transaction, "content", &uid, &now)?;
        }
        transaction.commit()?;
        self.get_content(content_id)?
            .ok_or_else(|| StorageError::Invalid("内容创建后无法读取。".to_string()))
    }

    pub fn update_content(
        &self,
        content_id: i64,
        patch: ContentPatch,
    ) -> Result<Option<Content>, StorageError> {
        self.initialize()?;
        let current = match self.get_content(content_id)? {
            Some(value) => value,
            None => return Ok(None),
        };
        let text_changed = patch
            .text
            .as_deref()
            .is_some_and(|text| text != current.text);
        let next_text = patch.text.unwrap_or_else(|| current.text.clone());
        let next_hash = if text_changed {
            text_hash(&next_text)
        } else {
            current.text_hash.clone()
        };
        let next_lemma = if text_changed && current.kind.is_lexical() {
            Some(next_text.to_lowercase())
        } else {
            current.lemma.clone()
        };
        let next_translation = if patch.translation_changed {
            patch.translation
        } else {
            current.translation.clone()
        };
        let next_meta = patch.meta.unwrap_or_else(|| current.meta.clone());
        let meta_json = json_text(&next_meta)?;
        let collections_replace = patch.collection_ids.is_some();
        let next_collection_ids = patch.collection_ids.clone().unwrap_or_else(|| {
            current
                .collections
                .iter()
                .map(|collection| collection.id)
                .collect()
        });

        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;
        let content_fork_modes: Vec<(String,)> = {
            let mut statement = transaction.prepare(
                "SELECT DISTINCT col.fork_mode FROM collection_contents cc \
                 JOIN collections col ON col.id = cc.collection_id WHERE cc.content_id = ?",
            )?;
            statement
                .query_map([content_id], |row| Ok((row.get::<_, String>(0)?,)))?
                .collect::<Result<Vec<_>, _>>()?
        };
        if content_fork_modes
            .iter()
            .any(|(mode,)| mode == "snapshot")
        {
            return Err(StorageError::ReadOnly(
                "公共集合为只读，请先复制为我的集合。".to_string(),
            ));
        }
        if let Some(collection_ids) = patch.collection_ids.as_ref() {
            for collection_id in collection_ids {
                let fork_mode: Option<String> = transaction
                    .query_row(
                        "SELECT fork_mode FROM collections WHERE id = ?",
                        [collection_id],
                        |row| row.get(0),
                    )
                    .optional()?;
                if fork_mode.as_deref() == Some("snapshot") {
                    return Err(StorageError::ReadOnly(
                        "公共集合为只读，请先复制为我的集合。".to_string(),
                    ));
                }
            }
        }
        let now = now_iso();
        if text_changed || collections_replace {
            for collection_id in &next_collection_ids {
                let duplicate: Option<i64> = transaction
                    .query_row(
                        "SELECT cc.content_id FROM collection_contents cc \
                         JOIN contents c ON c.id = cc.content_id \
                         WHERE c.kind = ? AND cc.collection_id = ? \
                         AND cc.text_hash = ? AND cc.content_id != ? LIMIT 1",
                        (current.kind.as_str(), collection_id, &next_hash, content_id),
                        |row| row.get(0),
                    )
                    .ok();
                if duplicate.is_some() {
                    return Err(StorageError::DuplicateInCollection {
                        kind: current.kind.as_str().to_string(),
                        text: next_text,
                    });
                }
            }
        }

        transaction.execute(
            r#"
            UPDATE contents SET
                text = ?, lemma = ?, text_hash = ?, translation = ?,
                meta = ?, updated_at = ?
            WHERE id = ?
            "#,
            params![
                &next_text,
                &next_lemma,
                &next_hash,
                &next_translation,
                &meta_json,
                &now,
                content_id,
            ],
        )?;
        if text_changed {
            transaction.execute(
                "UPDATE collection_contents SET text_hash = ? WHERE content_id = ?",
                (&next_hash, content_id),
            )?;
        }
        if let Some(collection_ids) = patch.collection_ids {
            transaction.execute(
                "DELETE FROM collection_contents WHERE content_id = ?",
                [content_id],
            )?;
            for collection_id in collection_ids {
                transaction.execute(
                    "INSERT OR IGNORE INTO collection_contents \
                     (collection_id, content_id, text_hash, created_at) VALUES (?, ?, ?, ?)",
                    params![collection_id, content_id, &next_hash, &now],
                )?;
            }
        }
        if collections_allow_sync(&transaction, &next_collection_ids)? {
            enqueue_outbox(&transaction, "content", &current.uid, &now)?;
        }
        transaction.commit()?;
        self.get_content(content_id)
    }

    pub fn delete_content(&self, content_id: i64) -> Result<bool, StorageError> {
        self.initialize()?;
        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;
        let snapshot_count: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM collection_contents cc \
             JOIN collections col ON col.id = cc.collection_id \
             WHERE cc.content_id = ? AND col.fork_mode = 'snapshot'",
            [content_id],
            |row| row.get(0),
        )?;
        if snapshot_count > 0 {
            return Err(StorageError::ReadOnly(
                "公共集合为只读，请先复制为我的集合。".to_string(),
            ));
        }
        let uid: Option<String> = transaction
            .query_row(
                "SELECT uid FROM contents WHERE id = ?",
                [content_id],
                |row| row.get(0),
            )
            .ok();
        let Some(uid) = uid else {
            return Ok(false);
        };
        let now = now_iso();
        let should_sync = content_sync_allowed(&transaction, content_id)?;
        if should_sync {
            if let Some(mut record) = build_content_record_by_id(&transaction, content_id, None)? {
                record.deleted = true;
                record.updated_at = now.clone();
                let payload = serde_json::to_string(&record)
                    .map_err(|error| StorageError::Invalid(format!("序列化失败：{error}")))?;
                save_tombstone(&transaction, "content", &uid, &payload, &now)?;
                enqueue_outbox(&transaction, "content", &uid, &now)?;
            }
        }
        let changed = transaction.execute("DELETE FROM contents WHERE id = ?", [content_id])?;
        transaction.commit()?;
        Ok(changed > 0)
    }

    pub fn record_practice(
        &self,
        content_id: i64,
        accuracy: Option<f64>,
        _duration_seconds: Option<f64>,
    ) -> Result<Option<Content>, StorageError> {
        self.initialize()?;
        let current = match self.get_content(content_id)? {
            Some(value) => value,
            None => return Ok(None),
        };
        let mut best = current.best_accuracy;
        if let Some(value) = accuracy {
            let clamped = value.clamp(0.0, 1.0);
            best = Some(match best {
                Some(existing) => existing.max(clamped),
                None => clamped,
            });
        }
        let connection = self.connect()?;
        let now = now_iso();
        connection.execute(
            r#"
            UPDATE contents SET
                practice_count = practice_count + 1,
                last_practiced_at = ?,
                best_accuracy = ?,
                progress_updated_at = ?,
                updated_at = ?
            WHERE id = ?
            "#,
            (&now, best, &now, &now, content_id),
        )?;
        if content_sync_allowed(&connection, content_id)? {
            enqueue_outbox(&connection, "progress", &current.uid, &now)?;
        }
        self.get_content(content_id)
    }

    pub fn content_stats(&self, kind: Option<ContentKind>) -> Result<ContentStats, StorageError> {
        self.initialize()?;
        let now = now_iso();
        let connection = self.connect()?;
        let map_row = |row: &Row<'_>| -> rusqlite::Result<ContentStats> {
            Ok(ContentStats {
                total: row.get("total")?,
                unadded: row.get("unadded")?,
                due: row.get("due")?,
                learning: row.get("learning")?,
                review: row.get("review")?,
            })
        };
        let base_sql = r#"
            SELECT
                COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN card.content_id IS NULL THEN 1 ELSE 0 END), 0) AS unadded,
                COALESCE(SUM(CASE WHEN card.due <= ? THEN 1 ELSE 0 END), 0) AS due,
                COALESCE(SUM(CASE WHEN card.state = 1 THEN 1 ELSE 0 END), 0) AS learning,
                COALESCE(SUM(CASE WHEN card.state IN (2, 3) THEN 1 ELSE 0 END), 0) AS review
            FROM contents c
            LEFT JOIN content_cards card ON card.content_id = c.id
        "#;
        let stats = match kind {
            Some(kind) => connection.query_row(
                &format!("{base_sql} WHERE c.kind = ?"),
                params![&now, kind.as_str()],
                map_row,
            )?,
            None => connection.query_row(base_sql, params![&now], map_row)?,
        };
        Ok(stats)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::*;

    #[test]
    fn content_create_meta_and_practice_stats() {
        let (_dir, storage) = setup();
        let meta = ContentMeta {
            chunks: vec![chunk()],
            units: vec![unit()],
            ..Default::default()
        };
        let created = storage
            .create_content(NewContent {
                kind: ContentKind::Sentence,
                text: "I like apples.",
                translation: Some("我喜欢苹果。"),
                collection_ids: &[],
                meta: &meta,
            })
            .expect("create");
        assert!(created.id > 0);
        assert_eq!(created.kind, ContentKind::Sentence);
        assert_eq!(created.meta.chunks[0].text, "I like");
        assert!(created.card.is_none());

        let practised = storage
            .record_practice(created.id, Some(0.75), None)
            .expect("practice")
            .expect("record");
        assert_eq!(practised.practice_count, 1);
        assert_eq!(practised.best_accuracy, Some(0.75));
        let practised = storage
            .record_practice(created.id, Some(0.5), None)
            .expect("practice")
            .expect("record");
        assert_eq!(practised.practice_count, 2);
        assert_eq!(practised.best_accuracy, Some(0.75));

        assert_eq!(
            storage
                .list_contents(None, None, Some(ContentKind::Sentence), 50)
                .expect("list")[0]
                .id,
            created.id
        );
        assert!(storage.delete_content(created.id).expect("delete"));
        assert!(storage.get_content(created.id).expect("get").is_none());
    }

    #[test]
    fn word_unique_only_within_collection() {
        let (_dir, storage) = setup();
        let collection = create_collection(&storage, "Deck");
        let other = create_collection(&storage, "Other");
        let created = create_word(&storage, "apple", Some(collection.id));
        assert_eq!(
            created
                .collections
                .iter()
                .map(|collection| collection.id)
                .collect::<Vec<_>>(),
            vec![collection.id]
        );
        assert_eq!(created.lemma.as_deref(), Some("apple"));

        let duplicate = storage.create_content(NewContent {
            kind: ContentKind::Word,
            text: "Apple",
            translation: None,
            collection_ids: &[collection.id],
            meta: &ContentMeta::default(),
        });
        assert!(matches!(
            duplicate,
            Err(StorageError::DuplicateInCollection { .. })
        ));

        let other_word = storage
            .create_content(NewContent {
                kind: ContentKind::Word,
                text: "Apple",
                translation: None,
                collection_ids: &[other.id],
                meta: &ContentMeta::default(),
            })
            .expect("same word in another collection");
        assert_ne!(other_word.id, created.id);
        assert_eq!(
            other_word
                .collections
                .iter()
                .map(|collection| collection.id)
                .collect::<Vec<_>>(),
            vec![other.id]
        );

        let cleared = storage
            .update_content(
                created.id,
                ContentPatch {
                    collection_ids: Some(vec![]),
                    ..Default::default()
                },
            )
            .expect("clear collections")
            .expect("record");
        assert!(cleared.collections.is_empty());
    }

    #[test]
    fn phrase_filter_and_stats() {
        let (_dir, storage) = setup();
        let collection = create_collection(&storage, "Deck");
        let examples = [WordExample {
            sentence: "I look forward to seeing you.".to_string(),
            translation: Some("我期待见到你。".to_string()),
        }];
        let phrase = create_phrase(&storage, "look forward to", Some(collection.id));
        let updated = storage
            .update_content(
                phrase.id,
                ContentPatch {
                    translation_changed: true,
                    translation: Some("期待".to_string()),
                    meta: Some(ContentMeta {
                        examples: examples.to_vec(),
                        ..phrase.meta.clone()
                    }),
                    ..Default::default()
                },
            )
            .expect("update")
            .expect("record");
        assert_eq!(updated.kind, ContentKind::Phrase);
        assert_eq!(updated.translation.as_deref(), Some("期待"));
        assert!(
            updated.meta.examples[0]
                .sentence
                .starts_with("I look forward")
        );

        assert_eq!(
            storage
                .list_contents(None, None, Some(ContentKind::Phrase), 50)
                .expect("phrases")
                .len(),
            1
        );
        assert!(
            storage
                .list_contents(None, None, Some(ContentKind::Word), 50)
                .expect("words")
                .is_empty()
        );
        storage.put_content_card(phrase.id).expect("card");
        let stats = storage
            .content_stats(Some(ContentKind::Phrase))
            .expect("stats");
        assert_eq!(stats.total, 1);
        assert_eq!(stats.unadded, 0);
        assert_eq!(stats.learning, 1);
    }

    #[test]
    fn word_meta_clear_fields() {
        let (_dir, storage) = setup();
        let word = create_word(&storage, "apple", None);
        let updated = storage
            .update_content(
                word.id,
                ContentPatch {
                    translation_changed: true,
                    translation: None,
                    meta: Some(ContentMeta {
                        phonetic: Some("/ˈæpəl/".to_string()),
                        ..word.meta.clone()
                    }),
                    ..Default::default()
                },
            )
            .expect("update")
            .expect("record");
        assert_eq!(updated.translation, None);
        assert_eq!(updated.meta.phonetic.as_deref(), Some("/ˈæpəl/"));
    }
}
