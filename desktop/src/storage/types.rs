use serde::{Deserialize, Deserializer, Serialize};

#[derive(Deserialize)]
#[serde(untagged)]
enum UposValue {
    Single(String),
    Multiple(Vec<String>),
}

fn deserialize_upos<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<UposValue>::deserialize(deserializer)?;
    Ok(value.and_then(|value| {
        let values = match value {
            UposValue::Single(single) => vec![single],
            UposValue::Multiple(multiple) => multiple,
        };
        let mut result: Vec<String> = Vec::new();
        for item in values {
            let trimmed = item.trim();
            if !trimmed.is_empty() && !result.iter().any(|existing| existing == trimmed) {
                result.push(trimmed.to_string());
            }
        }
        if result.is_empty() {
            None
        } else {
            Some(result.join(", "))
        }
    }))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Chunk {
    pub index: i64,
    pub text: String,
    #[serde(default)]
    pub translation: Option<String>,
    pub role: String,
    pub role_label: String,
    #[serde(default)]
    pub start_char: Option<i64>,
    #[serde(default)]
    pub end_char: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Unit {
    pub index: i64,
    pub text: String,
    pub kind: String,
    #[serde(default)]
    pub sentence_index: i64,
    #[serde(default)]
    pub chunk_indexes: Vec<i64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ContentKind {
    Word,
    Phrase,
    Sentence,
}

impl ContentKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Word => "word",
            Self::Phrase => "phrase",
            Self::Sentence => "sentence",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "word" => Some(Self::Word),
            "phrase" => Some(Self::Phrase),
            "sentence" => Some(Self::Sentence),
            _ => None,
        }
    }

    pub fn is_lexical(self) -> bool {
        matches!(self, Self::Word | Self::Phrase)
    }
}

impl std::fmt::Display for ContentKind {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WordInflection {
    pub label: String,
    pub form: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WordExample {
    pub sentence: String,
    #[serde(default)]
    pub translation: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WordCollocation {
    pub phrase: String,
    #[serde(default)]
    pub meaning: Option<String>,
    #[serde(default)]
    pub example: Option<String>,
    #[serde(default)]
    pub example_translation: Option<String>,
    #[serde(default)]
    pub examples: Vec<WordExample>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WordPhrase {
    pub phrase: String,
    pub translation: String,
    #[serde(default)]
    pub examples: Vec<WordExample>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WordSense {
    pub upos: String,
    pub translation: String,
    #[serde(default)]
    pub phrases: Vec<WordPhrase>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ContentReview {
    pub rating: i64,
    pub reviewed_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ContentMeta {
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub phonetic: Option<String>,
    #[serde(default, deserialize_with = "deserialize_upos")]
    pub upos: Option<String>,
    #[serde(default)]
    pub senses: Vec<WordSense>,
    #[serde(default)]
    pub generated_at: Option<String>,
    #[serde(default)]
    pub inflections: Vec<WordInflection>,
    #[serde(default)]
    pub collocations: Vec<WordCollocation>,
    #[serde(default)]
    pub examples: Vec<WordExample>,
    #[serde(default)]
    pub chunks: Vec<Chunk>,
    #[serde(default)]
    pub units: Vec<Unit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ContentCollection {
    pub id: i64,
    pub uid: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ContentCard {
    pub state: String,
    pub due: String,
    pub reps: i64,
    pub lapses: i64,
    pub last_review: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Content {
    pub id: i64,
    pub uid: String,
    pub kind: ContentKind,
    pub collections: Vec<ContentCollection>,
    pub text: String,
    pub lemma: Option<String>,
    pub text_hash: String,
    pub translation: Option<String>,
    pub practice_count: i64,
    pub last_practiced_at: Option<String>,
    pub best_accuracy: Option<f64>,
    pub meta: ContentMeta,
    pub card: Option<ContentCard>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reviews: Option<Vec<ContentReview>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Collection {
    pub id: i64,
    pub uid: String,
    pub name: String,
    pub color: String,
    #[serde(default)]
    pub source_collection_id: String,
    #[serde(default)]
    pub source_revision: i64,
    #[serde(default)]
    pub fork_mode: String,
    #[serde(default = "default_sync_enabled")]
    pub sync_enabled: bool,
    pub sentence_count: i64,
    pub word_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

fn default_sync_enabled() -> bool {
    true
}

#[derive(Debug, Clone)]
pub struct CollectionImportContent {
    pub uid: String,
    pub kind: ContentKind,
    pub text: String,
    pub translation: Option<String>,
    pub meta: ContentMeta,
}

#[derive(Debug, Clone)]
pub struct CollectionImport {
    pub collection_id: String,
    pub revision: i64,
    pub name: String,
    pub color: String,
    pub local_origin: bool,
    pub contents: Vec<CollectionImportContent>,
}

#[derive(Debug, Clone)]
pub struct CollectionExportContent {
    pub uid: String,
    pub kind: ContentKind,
    pub text: String,
    pub translation: Option<String>,
    pub meta: ContentMeta,
}

#[derive(Debug, Clone)]
pub struct CollectionExport {
    pub collection_id: String,
    pub revision: i64,
    pub name: String,
    pub color: String,
    pub local_origin: bool,
    pub contents: Vec<CollectionExportContent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivityDay {
    pub date: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardStats {
    pub words: i64,
    pub sentences: i64,
    pub collections: i64,
    pub due_words: i64,
    pub due_sentences: i64,
    pub new_words: i64,
    pub new_sentences: i64,
    pub reviews_today: i64,
    pub activity: Vec<ActivityDay>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContentStats {
    pub total: i64,
    pub unadded: i64,
    pub due: i64,
    pub learning: i64,
    pub review: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChunkRequest {
    pub text: String,
    #[serde(default)]
    pub chunks: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChunkResponse {
    pub text: String,
    pub chunks: Vec<Chunk>,
    pub units: Vec<Unit>,
    #[serde(default = "default_sentence_count")]
    pub sentence_count: i64,
}

fn default_sentence_count() -> i64 {
    1
}
