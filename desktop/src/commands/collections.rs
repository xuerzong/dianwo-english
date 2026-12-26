use serde::Serialize;
use tauri::State;

use crate::error::ApiError;
use crate::services::collections;
use crate::services::types::{CollectionCreate, CollectionUpdate};
use crate::state::AppState;
use crate::storage::types::Collection;

#[tauri::command]
pub fn list_collections(state: State<'_, AppState>) -> Result<Vec<Collection>, ApiError> {
    collections::list(&state)
}

#[tauri::command]
pub fn get_collection(
    state: State<'_, AppState>,
    collection_id: i64,
) -> Result<Collection, ApiError> {
    collections::get(&state, collection_id)
}

#[tauri::command]
pub fn create_collection(
    state: State<'_, AppState>,
    payload: CollectionCreate,
) -> Result<Collection, ApiError> {
    collections::create(&state, payload)
}

#[tauri::command]
pub fn update_collection(
    state: State<'_, AppState>,
    collection_id: i64,
    payload: CollectionUpdate,
) -> Result<Collection, ApiError> {
    collections::update(&state, collection_id, payload)
}

#[tauri::command]
pub fn delete_collection(state: State<'_, AppState>, collection_id: i64) -> Result<(), ApiError> {
    collections::delete(&state, collection_id)
}

#[tauri::command]
pub fn import_collection(
    state: State<'_, AppState>,
    content: String,
) -> Result<Collection, ApiError> {
    let package = crate::dpkg::parse(&content)?;
    Ok(state.storage.import_collection(&package)?)
}

#[tauri::command]
pub fn copy_collection(
    state: State<'_, AppState>,
    collection_id: i64,
) -> Result<Collection, ApiError> {
    Ok(state.storage.copy_reference_collection(collection_id)?)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedCollection {
    pub file_name: String,
}

#[tauri::command]
pub fn enable_collection_sync(
    state: State<'_, AppState>,
    collection_id: i64,
) -> Result<Collection, ApiError> {
    state
        .storage
        .enable_collection_sync(collection_id)?
        .ok_or_else(|| ApiError::not_found("集合不存在。"))
}

#[tauri::command]
pub fn export_collection(
    state: State<'_, AppState>,
    collection_id: i64,
    path: String,
) -> Result<ExportedCollection, ApiError> {
    let export = state
        .storage
        .export_collection(collection_id)?
        .ok_or_else(|| ApiError::not_found("集合不存在。"))?;
    let package = crate::dpkg::build(&export)?;
    std::fs::write(&path, package.content.as_bytes())
        .map_err(|error| ApiError::new(500, format!("保存离线包失败：{error}"), None))?;
    Ok(ExportedCollection {
        file_name: package.file_name,
    })
}
