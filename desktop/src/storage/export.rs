use super::types::{CollectionExport, CollectionExportContent, ContentKind, ContentMeta};
use super::{Storage, StorageError};

impl Storage {
    pub fn export_collection(
        &self,
        collection_id: i64,
    ) -> Result<Option<CollectionExport>, StorageError> {
        self.initialize()?;
        let Some(collection) = self.get_collection(collection_id)? else {
            return Ok(None);
        };
        let connection = self.connect()?;
        let mut statement = connection.prepare(
            "SELECT c.uid, c.kind, c.text, c.translation, c.meta, rb.source_content_uid \
             FROM collection_contents cc \
             JOIN contents c ON c.id = cc.content_id \
             LEFT JOIN reference_baselines rb \
               ON rb.collection_id = cc.collection_id AND rb.local_content_uid = c.uid \
             WHERE cc.collection_id = ? \
             ORDER BY c.created_at ASC, c.id ASC",
        )?;
        let rows = statement.query_map([collection_id], |row| {
            let local_uid: String = row.get(0)?;
            let kind_value: String = row.get(1)?;
            let kind = ContentKind::parse(&kind_value).unwrap_or(ContentKind::Word);
            let text: String = row.get(2)?;
            let translation: Option<String> = row.get(3)?;
            let meta_json: String = row.get(4)?;
            let meta = serde_json::from_str::<ContentMeta>(&meta_json).unwrap_or_default();
            let source_uid: Option<String> = row.get(5)?;
            let uid = source_uid
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .unwrap_or(local_uid);
            Ok(CollectionExportContent {
                uid,
                kind,
                text,
                translation,
                meta,
            })
        })?;
        let contents = rows.collect::<Result<Vec<_>, _>>()?;
        let use_source = !collection.source_collection_id.trim().is_empty();
        let collection_id = if use_source {
            collection.source_collection_id.trim().to_string()
        } else {
            collection.uid.clone()
        };
        let revision = if use_source {
            collection.source_revision.max(0)
        } else {
            0
        };
        Ok(Some(CollectionExport {
            collection_id,
            revision,
            name: collection.name,
            color: collection.color,
            local_origin: !use_source,
            contents,
        }))
    }
}

#[cfg(test)]
mod tests {
    use crate::dpkg::parse;
    use crate::storage::test_support::setup;
    use crate::storage::types::{ContentMeta, WordExample};
    use crate::storage::{ContentPatch, NewContent};
    use serde_json::json;

    #[test]
    fn exports_local_collection_and_reference_metadata() {
        let (_dir, storage) = setup();
        let collection = storage
            .create_collection("雅思词汇", "#22c55e")
            .expect("create collection");
        let meta = ContentMeta {
            examples: vec![WordExample {
                sentence: "I like apples.".to_string(),
                translation: Some("我喜欢苹果。".to_string()),
            }],
            ..Default::default()
        };
        storage
            .create_content(NewContent {
                kind: crate::storage::types::ContentKind::Sentence,
                text: "  I like apples.  ",
                translation: Some("我喜欢苹果。"),
                collection_ids: &[collection.id],
                meta: &meta,
            })
            .expect("create content");

        let exported = storage
            .export_collection(collection.id)
            .expect("export")
            .expect("collection");
        assert_eq!(exported.collection_id, collection.uid);
        assert_eq!(exported.revision, 0);
        assert_eq!(exported.name, "雅思词汇");
        assert_eq!(exported.color, "#22c55e");
        assert!(exported.local_origin);
        assert_eq!(exported.contents.len(), 1);
        assert_eq!(exported.contents[0].text, "I like apples.");
        assert_eq!(
            exported.contents[0].translation.as_deref(),
            Some("我喜欢苹果。")
        );
        assert_eq!(exported.contents[0].meta.examples.len(), 1);

        let package = crate::dpkg::build(&exported).expect("build");
        assert_eq!(package.file_name, "雅思词汇.dpkg");
        let value: serde_json::Value = serde_json::from_str(&package.content).expect("json");
        assert_eq!(value["origin"], "local");
        let parsed = parse(&package.content).expect("parse");
        assert_eq!(parsed.collection_id, collection.uid);
        assert_eq!(parsed.revision, 0);
        assert!(parsed.local_origin);
        assert_eq!(parsed.name, "雅思词汇");
        assert_eq!(parsed.contents.len(), 1);
        assert_eq!(parsed.contents[0].uid, exported.contents[0].uid);
        assert_eq!(
            parsed.contents[0].translation.as_deref(),
            Some("我喜欢苹果。")
        );
        assert_eq!(parsed.contents[0].meta.examples.len(), 1);

        let imported = storage
            .import_collection(&parsed)
            .expect("import exported package");
        assert_eq!(imported.fork_mode, "copy");
        assert_eq!(imported.source_collection_id, "");
        assert_eq!(imported.source_revision, 0);
        assert!(!imported.sync_enabled);
        let reexported = storage
            .export_collection(imported.id)
            .expect("re-export")
            .expect("collection");
        assert_eq!(reexported.collection_id, imported.uid);
        assert_eq!(reexported.revision, 0);
        assert!(reexported.local_origin);
        assert_ne!(reexported.contents[0].uid, exported.contents[0].uid);
    }

    #[test]
    fn exports_updated_local_collection_content() {
        let (_dir, storage) = setup();
        let collection = storage
            .create_collection("Words", "#3d8bff")
            .expect("create collection");
        let created = storage
            .create_content(NewContent {
                kind: crate::storage::types::ContentKind::Word,
                text: "apple",
                translation: Some("苹果"),
                collection_ids: &[collection.id],
                meta: &ContentMeta::default(),
            })
            .expect("create word");
        storage
            .update_content(
                created.id,
                ContentPatch {
                    text: Some("apples".to_string()),
                    translation: Some("苹果（复数）".to_string()),
                    translation_changed: true,
                    collection_ids: None,
                    meta: None,
                },
            )
            .expect("update word");

        let exported = storage
            .export_collection(collection.id)
            .expect("export")
            .expect("collection");
        let package = crate::dpkg::build(&exported).expect("build");
        let value: serde_json::Value = serde_json::from_str(&package.content).expect("json");
        assert_eq!(value["contents"][0]["text"], "apples");
        assert_eq!(value["contents"][0]["translation"], "苹果（复数）");
        assert_eq!(value["contents"][0]["uid"], serde_json::json!(created.uid));
    }

    #[test]
    fn exports_reference_collection_with_source_identity() {
        let (_dir, storage) = setup();
        let package = parse(
            &json!({
                "format": "dianwo.dpkg",
                "version": 1,
                "collection_id": "dcol_test",
                "revision": 12,
                "collection": { "name": "公开集合", "color": "#22c55e" },
                "contents": [
                    { "uid": "ct_apple", "kind": "word", "text": "apple", "translation": "苹果", "meta": { "phonetic": "/ˈæpl/" } }
                ]
            })
            .to_string(),
        )
        .expect("parse");
        let imported = storage.import_collection(&package).expect("import");
        assert_eq!(imported.fork_mode, "reference");
        assert!(!imported.sync_enabled);
        let exported = storage
            .export_collection(imported.id)
            .expect("export")
            .expect("collection");
        assert_eq!(exported.collection_id, "dcol_test");
        assert_eq!(exported.revision, 12);
        assert!(!exported.local_origin);
        assert_eq!(exported.contents[0].uid, "ct_apple");
    }
}
