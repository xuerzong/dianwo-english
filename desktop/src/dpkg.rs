use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::config::normalise_whitespace;
use crate::error::ApiError;
use crate::storage::text_hash;
use crate::storage::types::{
    CollectionExport, CollectionImport, CollectionImportContent, ContentKind, ContentMeta,
};
use crate::util::now_iso;
use crate::validate::{validate_color, validate_str_len};

const DPKG_FORMAT: &str = "dianwo.dpkg";
const DPKG_VERSION: u32 = 1;
const MAX_CONTENTS: usize = 100_000;

fn default_version() -> u32 {
    DPKG_VERSION
}

#[derive(Debug, Serialize)]
struct BuiltCollection<'a> {
    source_id: &'a str,
    name: &'a str,
    color: &'a str,
}

#[derive(Debug, Serialize)]
struct BuiltContent<'a> {
    uid: &'a str,
    kind: &'a str,
    text: &'a str,
    translation: Option<&'a str>,
    meta: &'a ContentMeta,
}

#[derive(Debug, Serialize)]
struct BuiltDpkg<'a> {
    format: &'static str,
    version: u32,
    exported_at: String,
    collection_id: &'a str,
    revision: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<&'static str>,
    collection: BuiltCollection<'a>,
    contents: Vec<BuiltContent<'a>>,
}

pub struct BuiltCollectionDpkg {
    pub file_name: String,
    pub content: String,
}

pub fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|character| {
            if character.is_control()
                || matches!(
                    character,
                    '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
            {
                '_'
            } else {
                character
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.');
    let base = if trimmed.is_empty() {
        "collection"
    } else {
        trimmed
    };
    if base.to_lowercase().ends_with(".dpkg") {
        base.to_string()
    } else {
        format!("{base}.dpkg")
    }
}

pub fn build(export: &CollectionExport) -> Result<BuiltCollectionDpkg, ApiError> {
    let collection_id = export.collection_id.trim();
    if collection_id.is_empty() {
        return Err(ApiError::validation("集合缺少 ID，无法导出离线包。"));
    }
    validate_str_len(collection_id, 1, 64, "集合 ID")?;
    if export.contents.len() > MAX_CONTENTS {
        return Err(ApiError::validation(format!(
            "离线包内容数量不能超过 {MAX_CONTENTS} 条。"
        )));
    }
    let contents = export
        .contents
        .iter()
        .map(|content| BuiltContent {
            uid: content.uid.as_str(),
            kind: content.kind.as_str(),
            text: content.text.as_str(),
            translation: content.translation.as_deref(),
            meta: &content.meta,
        })
        .collect();
    let payload = BuiltDpkg {
        format: DPKG_FORMAT,
        version: DPKG_VERSION,
        exported_at: now_iso(),
        collection_id,
        revision: export.revision.max(0),
        origin: if export.local_origin {
            Some("local")
        } else {
            None
        },
        collection: BuiltCollection {
            source_id: collection_id,
            name: export.name.as_str(),
            color: export.color.as_str(),
        },
        contents,
    };
    let content = serde_json::to_string(&payload)
        .map_err(|error| ApiError::new(500, format!("生成离线包失败：{error}"), None))?;
    Ok(BuiltCollectionDpkg {
        file_name: sanitize_file_name(&export.name),
        content,
    })
}

#[derive(Debug, Deserialize)]
struct RawDpkg {
    #[serde(default)]
    format: String,
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    collection_id: String,
    #[serde(default)]
    revision: i64,
    #[serde(default)]
    origin: String,
    collection: Option<RawCollection>,
    #[serde(default)]
    contents: Vec<RawContent>,
}

#[derive(Debug, Deserialize)]
struct RawCollection {
    #[serde(default)]
    source_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    color: String,
}

#[derive(Debug, Deserialize)]
struct RawContent {
    #[serde(default)]
    uid: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    translation: Option<String>,
    #[serde(default)]
    meta: Option<Value>,
}

pub fn parse(content: &str) -> Result<CollectionImport, ApiError> {
    let raw: RawDpkg = serde_json::from_str(content)
        .map_err(|error| ApiError::validation(format!("离线包格式错误：{error}")))?;
    if raw.format != DPKG_FORMAT {
        return Err(ApiError::validation("不是有效的 Dianwo 离线包（dpkg）。"));
    }
    if raw.version != DPKG_VERSION {
        return Err(ApiError::validation(format!(
            "不支持的离线包版本：{}。",
            raw.version
        )));
    }
    let raw_collection = raw
        .collection
        .ok_or_else(|| ApiError::validation("离线包缺少集合信息。"))?;
    let collection_id = if raw.collection_id.trim().is_empty() {
        raw_collection.source_id.trim().to_string()
    } else {
        raw.collection_id.trim().to_string()
    };
    if collection_id.is_empty() {
        return Err(ApiError::validation("离线包缺少集合 ID（collection_id）。"));
    }
    validate_str_len(&collection_id, 1, 64, "集合 ID")?;
    let name = raw_collection.name.trim().to_string();
    validate_str_len(&name, 1, 50, "集合名称")?;
    let color = if raw_collection.color.trim().is_empty() {
        "#3d8bff".to_string()
    } else {
        raw_collection.color.trim().to_string()
    };
    validate_color(&color)?;
    if raw.contents.len() > MAX_CONTENTS {
        return Err(ApiError::validation(format!(
            "离线包内容数量不能超过 {MAX_CONTENTS} 条。"
        )));
    }

    let mut seen = HashSet::new();
    let mut contents = Vec::with_capacity(raw.contents.len());
    for raw_content in raw.contents {
        let kind = ContentKind::parse(raw_content.kind.trim()).ok_or_else(|| {
            ApiError::validation("离线包中的内容类型只能是 word、phrase 或 sentence。")
        })?;
        let text = if kind == ContentKind::Sentence {
            normalise_whitespace(&raw_content.text)
        } else {
            raw_content.text.trim().to_string()
        };
        let max_len = if kind == ContentKind::Sentence { 500 } else { 100 };
        validate_str_len(&text, 1, max_len, "内容")?;
        let translation = raw_content
            .translation
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if let Some(value) = translation.as_deref() {
            validate_str_len(value, 0, 1000, "翻译")?;
        }
        let meta = match raw_content.meta {
            None | Some(Value::Null) => ContentMeta::default(),
            Some(value) => serde_json::from_value::<ContentMeta>(value)
                .map_err(|error| ApiError::validation(format!("离线包元数据格式错误：{error}")))?,
        };
        let dedupe_key = (kind.as_str().to_string(), text_hash(&text));
        if !seen.insert(dedupe_key) {
            continue;
        }
        let uid = if raw_content.uid.trim().is_empty() {
            Uuid::new_v4().to_string()
        } else {
            raw_content.uid.trim().to_string()
        };
        validate_str_len(&uid, 1, 64, "内容 ID")?;
        contents.push(CollectionImportContent {
            uid,
            kind,
            text,
            translation,
            meta,
        });
    }

    let origin = raw.origin.trim();
    let local_origin = if origin.is_empty() {
        !collection_id.starts_with("dcol_")
    } else {
        origin.eq_ignore_ascii_case("local")
    };
    Ok(CollectionImport {
        collection_id,
        revision: raw.revision.max(0),
        name,
        color,
        local_origin,
        contents,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_valid_dpkg_and_skips_duplicate_contents() {
        let content = json!({
            "format": "dianwo.dpkg",
            "version": 1,
            "collection_id": "dcol_yasipin",
            "revision": 42,
            "collection": { "name": "雅思词汇", "color": "#3d8bff" },
            "contents": [
                { "uid": "ct_apple", "kind": "word", "text": "apple", "translation": "苹果", "meta": { "phonetic": "/ˈæpl/" } },
                { "uid": "ct_apple_2", "kind": "word", "text": "apple", "translation": "苹果", "meta": {} },
                { "uid": "ct_sentence", "kind": "sentence", "text": "I  like   apples .", "translation": "我喜欢苹果", "meta": {} }
            ]
        })
        .to_string();
        let parsed = parse(&content).expect("parse");
        assert_eq!(parsed.collection_id, "dcol_yasipin");
        assert_eq!(parsed.revision, 42);
        assert_eq!(parsed.name, "雅思词汇");
        assert_eq!(parsed.color, "#3d8bff");
        assert_eq!(parsed.contents.len(), 2);
        assert_eq!(parsed.contents[0].uid, "ct_apple");
        assert_eq!(parsed.contents[0].text, "apple");
        assert_eq!(parsed.contents[1].uid, "ct_sentence");
        assert_eq!(parsed.contents[1].text, "I like apples .");
        assert_eq!(
            parsed.contents[0].meta.phonetic.as_deref(),
            Some("/ˈæpl/")
        );
    }

    #[test]
    fn treats_legacy_local_package_as_local_origin() {
        let content = json!({
            "format": "dianwo.dpkg",
            "version": 1,
            "collection_id": "a6a9d4a0-5e5a-4a0e-9c0e-1f2b3c4d5e6f",
            "collection": { "name": "本地集合", "color": "#3d8bff" },
            "contents": []
        })
        .to_string();
        assert!(parse(&content).expect("parse").local_origin);

        let public_content = json!({
            "format": "dianwo.dpkg",
            "version": 1,
            "collection_id": "dcol_public",
            "collection": { "name": "公共集合", "color": "#3d8bff" },
            "contents": []
        })
        .to_string();
        assert!(!parse(&public_content).expect("parse").local_origin);
    }

    #[test]
    fn rejects_invalid_dpkg() {
        let error = parse("{}").expect_err("invalid");
        assert_eq!(error.status, 422);
        let error = parse(
            &json!({
                "format": "other",
                "collection": { "name": "x" }
            })
            .to_string(),
        )
        .expect_err("format");
        assert_eq!(error.status, 422);
    }
}
