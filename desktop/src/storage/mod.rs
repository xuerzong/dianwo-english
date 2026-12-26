pub mod types;

mod collections;
mod contents;
mod error;
mod export;
mod hash;
mod import;
mod reviews;
mod scheduler;
mod schema;
mod stats;
mod sync;

#[cfg(test)]
mod test_support;

use std::path::PathBuf;
use std::sync::{Mutex, RwLock};
use std::time::Duration as StdDuration;

use fsrs::{DEFAULT_PARAMETERS, FSRS};
use rusqlite::Connection;
use serde::Serialize;
use serde::de::DeserializeOwned;

pub use contents::{ContentPatch, NewContent};
pub use error::StorageError;
#[allow(unused_imports)]
pub use hash::{normalise_text, text_hash};

const CARD_STATES: [(i64, &str); 3] = [(1, "learning"), (2, "review"), (3, "relearning")];

pub(super) fn state_from_card_state(card_state: Option<i64>) -> String {
    match card_state {
        None => "unadded".to_string(),
        Some(value) => CARD_STATES
            .iter()
            .find(|(state, _)| *state == value)
            .map(|(_, label)| (*label).to_string())
            .unwrap_or_else(|| "learning".to_string()),
    }
}

pub(super) fn parse_json_list<T: DeserializeOwned>(value: &str) -> Vec<T> {
    serde_json::from_str::<Vec<T>>(value).unwrap_or_default()
}

pub(super) fn json_text<T: Serialize>(value: &T) -> Result<String, StorageError> {
    serde_json::to_string(value)
        .map_err(|error| StorageError::Invalid(format!("序列化失败：{error}")))
}

pub struct Storage {
    db_path: RwLock<PathBuf>,
    initialized: Mutex<Option<PathBuf>>,
    scheduler: FSRS,
}

impl Storage {
    pub fn new(db_path: PathBuf) -> Self {
        let scheduler =
            FSRS::new(&DEFAULT_PARAMETERS).expect("FSRS-6 default parameters should be valid");
        Self {
            db_path: RwLock::new(db_path),
            initialized: Mutex::new(None),
            scheduler,
        }
    }

    pub(super) fn database_path(&self) -> PathBuf {
        self.db_path
            .read()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub(super) fn connect(&self) -> Result<Connection, StorageError> {
        let database_path = self.database_path();
        if let Some(parent) = database_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let connection = Connection::open(&database_path)?;
        connection.busy_timeout(StdDuration::from_secs(10))?;
        connection.execute_batch("PRAGMA foreign_keys=ON;")?;
        Ok(connection)
    }

    pub fn switch_database(&self, db_path: PathBuf) -> Result<(), StorageError> {
        let same_path = {
            let current = self
                .db_path
                .read()
                .unwrap_or_else(|error| error.into_inner());
            *current == db_path
        };
        if !same_path {
            {
                let mut current = self
                    .db_path
                    .write()
                    .unwrap_or_else(|error| error.into_inner());
                *current = db_path;
            }
            let mut initialized = self
                .initialized
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            *initialized = None;
        }
        self.initialize()
    }

    pub fn initialize(&self) -> Result<(), StorageError> {
        let active_path = self.database_path();
        let mut initialized = self
            .initialized
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if initialized.as_deref() == Some(active_path.as_path()) {
            return Ok(());
        }
        schema::initialize(self)?;
        *initialized = Some(active_path);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switches_database_and_keeps_accounts_isolated() {
        let dir = tempfile::tempdir().expect("temp dir");
        let first_path = dir.path().join("first.db");
        let second_path = dir.path().join("second.db");
        let storage = Storage::new(first_path.clone());
        storage
            .create_collection("First", "#3d8bff")
            .expect("create first collection");

        storage
            .switch_database(second_path)
            .expect("switch to second database");
        assert!(storage
            .list_collections()
            .expect("list second collections")
            .is_empty());
        storage
            .create_collection("Second", "#22c55e")
            .expect("create second collection");

        storage
            .switch_database(first_path)
            .expect("switch back to first database");
        let collections = storage.list_collections().expect("list first collections");
        assert_eq!(collections.len(), 1);
        assert_eq!(collections[0].name, "First");
    }
}
