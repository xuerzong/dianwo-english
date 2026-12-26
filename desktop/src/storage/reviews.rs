use rusqlite::params_from_iter;
use rusqlite::types::Value;
use uuid::Uuid;

use super::contents::{CONTENT_SELECT, attach_content_collections, content_from_row};
use super::sync::{content_sync_allowed, enqueue_outbox};
use super::types::*;
use super::{Storage, StorageError};
use crate::util::now_iso;

impl Storage {
    pub fn put_content_card(&self, content_id: i64) -> Result<Option<Content>, StorageError> {
        self.initialize()?;
        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;
        let exists: Option<(i64, String)> = transaction
            .query_row(
                "SELECT id, uid FROM contents WHERE id = ?",
                [content_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok();
        let Some((_, content_uid)) = exists else {
            return Ok(None);
        };
        let now = now_iso();
        let card: Option<i64> = transaction
            .query_row(
                "SELECT content_id FROM content_cards WHERE content_id = ?",
                [content_id],
                |row| row.get(0),
            )
            .ok();
        if card.is_none() {
            Self::insert_card(&transaction, content_id, &now)?;
        }
        transaction.execute(
            "UPDATE contents SET progress_updated_at = ? WHERE id = ?",
            (&now, content_id),
        )?;
        if content_sync_allowed(&transaction, content_id)? {
            enqueue_outbox(&transaction, "progress", &content_uid, &now)?;
        }
        transaction.commit()?;
        self.get_content(content_id)
    }

    pub fn delete_content_card(&self, content_id: i64) -> Result<bool, StorageError> {
        self.initialize()?;
        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;
        let content_uid: Option<String> = transaction
            .query_row(
                "SELECT uid FROM contents WHERE id = ?",
                [content_id],
                |row| row.get(0),
            )
            .ok();
        let Some(content_uid) = content_uid else {
            return Ok(false);
        };
        let now = now_iso();
        let changed = transaction.execute(
            "DELETE FROM content_cards WHERE content_id = ?",
            [content_id],
        )?;
        transaction.execute(
            "UPDATE contents SET progress_updated_at = ? WHERE id = ?",
            (&now, content_id),
        )?;
        if content_sync_allowed(&transaction, content_id)? {
            enqueue_outbox(&transaction, "progress", &content_uid, &now)?;
        }
        transaction.commit()?;
        Ok(changed > 0)
    }

    pub fn create_content_review(
        &self,
        content_id: i64,
        rating: i64,
    ) -> Result<Option<Content>, StorageError> {
        self.initialize()?;
        let mut connection = self.connect()?;
        let transaction = connection.transaction()?;
        let exists: Option<(i64, String)> = transaction
            .query_row(
                "SELECT id, uid FROM contents WHERE id = ?",
                [content_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok();
        let Some((_, content_uid)) = exists else {
            return Ok(None);
        };
        let now = now_iso();
        let should_sync = content_sync_allowed(&transaction, content_id)?;
        let card: Option<i64> = transaction
            .query_row(
                "SELECT content_id FROM content_cards WHERE content_id = ?",
                [content_id],
                |row| row.get(0),
            )
            .ok();
        if card.is_none() {
            Self::insert_card(&transaction, content_id, &now)?;
        }
        let review_log = self.review_card(&transaction, content_id, rating)?;
        if let Some(log) = review_log {
            let review_uid = Uuid::new_v4().to_string();
            transaction.execute(
                "INSERT INTO reviews (uid, content_id, rating, review_json, reviewed_at) \
                 VALUES (?, ?, ?, ?, ?)",
                (
                    &review_uid,
                    content_id,
                    rating,
                    log.to_json(),
                    &log.review_datetime,
                ),
            )?;
            if should_sync {
                enqueue_outbox(&transaction, "review", &review_uid, &log.review_datetime)?;
            }
        }
        transaction.execute(
            "UPDATE contents SET progress_updated_at = ? WHERE id = ?",
            (&now, content_id),
        )?;
        if should_sync {
            enqueue_outbox(&transaction, "progress", &content_uid, &now)?;
        }
        transaction.commit()?;
        self.get_content(content_id)
    }

    pub fn review_queue_items(
        &self,
        collection_id: Option<i64>,
        limit: i64,
    ) -> Result<Vec<Content>, StorageError> {
        self.initialize()?;
        let now = now_iso();
        let limit = limit.clamp(1, 100);
        let connection = self.connect()?;
        let collection_clause = if collection_id.is_some() {
            " AND EXISTS (SELECT 1 FROM collection_contents cc WHERE cc.content_id = c.id AND cc.collection_id = ?)"
        } else {
            ""
        };

        let mut due_values: Vec<Value> = vec![Value::Text(now)];
        if let Some(id) = collection_id {
            due_values.push(Value::Integer(id));
        }
        due_values.push(Value::Integer(limit));
        let due_sql = format!(
            "{CONTENT_SELECT} WHERE card.due <= ?{collection_clause} \
             ORDER BY card.due ASC, c.id ASC LIMIT ?"
        );
        let mut due_statement = connection.prepare(&due_sql)?;
        let mut items = due_statement
            .query_map(params_from_iter(due_values.iter()), content_from_row)?
            .collect::<Result<Vec<_>, _>>()?;

        let remaining = limit - items.len() as i64;
        if remaining <= 0 {
            attach_content_collections(&connection, &mut items)?;
            return Ok(items);
        }

        let mut new_values: Vec<Value> = Vec::new();
        if let Some(id) = collection_id {
            new_values.push(Value::Integer(id));
        }
        new_values.push(Value::Integer(remaining));
        let new_sql = format!(
            "{CONTENT_SELECT} WHERE card.content_id IS NULL{collection_clause} \
             ORDER BY c.created_at ASC, c.id ASC LIMIT ?"
        );
        let mut new_statement = connection.prepare(&new_sql)?;
        items.extend(
            new_statement
                .query_map(params_from_iter(new_values.iter()), content_from_row)?
                .collect::<Result<Vec<_>, _>>()?,
        );
        attach_content_collections(&connection, &mut items)?;
        Ok(items)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::*;
    use rusqlite::Connection;

    #[test]
    fn cards_reviews_queue_and_delete() {
        let (_dir, storage) = setup();
        let collection = create_collection(&storage, "Deck");
        let word = create_word(&storage, "apple", Some(collection.id));
        let sentence = create_sentence(&storage, "I eat an apple.", Some(collection.id));

        let queue = storage
            .review_queue_items(Some(collection.id), 10)
            .expect("queue");
        assert_eq!(queue.len(), 2);
        assert!(queue.iter().any(|item| item.kind == ContentKind::Word));
        assert!(queue.iter().any(|item| item.kind == ContentKind::Sentence));

        let reviewed_sentence = storage
            .create_content_review(sentence.id, 3)
            .expect("review")
            .expect("record");
        let reviewed_card = reviewed_sentence.card.as_ref().expect("card");
        assert_eq!(reviewed_card.reps, 1);
        assert!(!reviewed_card.due.is_empty());
        assert!(matches!(
            reviewed_card.state.as_str(),
            "learning" | "review"
        ));
        assert_eq!(
            reviewed_sentence.reviews.as_deref().map(|rows| rows.len()),
            Some(1)
        );

        let card = storage
            .put_content_card(word.id)
            .expect("card")
            .expect("record");
        assert_eq!(
            card.card.as_ref().map(|card| card.state.as_str()),
            Some("learning")
        );
        let easy = storage
            .create_content_review(word.id, 4)
            .expect("review")
            .expect("record");
        let easy_card = easy.card.as_ref().expect("card");
        assert_eq!(easy_card.state, "review");
        assert_eq!(easy_card.lapses, 0);
        let again = storage
            .create_content_review(word.id, 1)
            .expect("review")
            .expect("record");
        let again_card = again.card.as_ref().expect("card");
        assert_eq!(again_card.state, "relearning");
        assert_eq!(again_card.lapses, 1);
        assert!(
            storage
                .review_queue_items(None, 10)
                .expect("queue")
                .is_empty()
        );

        assert!(
            storage
                .delete_content_card(sentence.id)
                .expect("delete card")
        );
        assert!(
            storage
                .get_content(sentence.id)
                .expect("get")
                .expect("record")
                .card
                .is_none()
        );
        assert!(storage.delete_content(word.id).expect("delete"));
        assert!(storage.get_content(word.id).expect("get").is_none());
    }

    #[test]
    fn reviews_existing_python_card_json() {
        let (dir, storage) = setup();
        let word = create_word(&storage, "apple", None);
        {
            let connection = Connection::open(dir.path().join("dianwo.db")).expect("open");
            connection
                .execute(
                    "INSERT INTO content_cards (content_id, card_json, due, state, reps, lapses, \
                     last_review, created_at, updated_at) VALUES (?, ?, ?, 2, 3, 1, ?, ?, ?)",
                    rusqlite::params![
                        word.id,
                        r#"{"card_id": 1234567890123, "state": 2, "step": null, "stability": 5.5, "difficulty": 4.2, "due": "2020-01-01T00:00:00+00:00", "last_review": "2019-12-01T00:00:00+00:00"}"#,
                        "2020-01-01T00:00:00+00:00",
                        "2019-12-01T00:00:00+00:00",
                        "now",
                        "now",
                    ],
                )
                .expect("insert card");
        }
        let reviewed = storage
            .create_content_review(word.id, 3)
            .expect("review")
            .expect("record");
        let reviewed_card = reviewed.card.as_ref().expect("card");
        assert_eq!(reviewed_card.reps, 4);
        assert_eq!(reviewed_card.lapses, 1);
        assert_eq!(reviewed_card.state, "review");
        assert!(!reviewed_card.due.is_empty());
        assert_eq!(reviewed.reviews.unwrap_or_default().len(), 1);

        let connection = Connection::open(dir.path().join("dianwo.db")).expect("open");
        let card_json: String = connection
            .query_row(
                "SELECT card_json FROM content_cards WHERE content_id = ?",
                [word.id],
                |row| row.get(0),
            )
            .expect("card json");
        let parsed: serde_json::Value = serde_json::from_str(&card_json).expect("json");
        assert_eq!(parsed["card_id"], 1234567890123_i64);
        assert_eq!(parsed["state"], 2);
        assert!(parsed["stability"].is_number());
        assert!(parsed["difficulty"].is_number());
        assert!(parsed["last_review"].is_string());
    }
}
