mod chunker;
mod commands;
mod config;
mod dpkg;
mod error;
mod http;
mod json_fields;
mod mcp;
mod models;
mod services;
mod state;
mod storage;
mod sync;
mod tts;
mod util;
mod validate;

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use serde::Serialize;
use tauri::Manager;

use crate::state::AppState;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SystemFont {
    name: String,
    aliases: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SystemFonts {
    all: Vec<SystemFont>,
}

static SYSTEM_FONTS: OnceLock<SystemFonts> = OnceLock::new();

fn load_system_fonts() -> SystemFonts {
    let mut database = fontdb::Database::new();
    database.load_system_fonts();
    let mut groups: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for face in database.faces() {
        let mut families = BTreeSet::new();
        for (family, _) in &face.families {
            let family = family.trim();
            if !family.is_empty() {
                families.insert(family.to_string());
            }
        }
        if families.is_empty() {
            continue;
        }
        for family in &families {
            groups
                .entry(family.clone())
                .or_default()
                .extend(families.iter().cloned());
        }
    }
    let mut all: Vec<SystemFont> = groups
        .into_iter()
        .map(|(name, aliases)| SystemFont {
            name,
            aliases: aliases.into_iter().collect(),
        })
        .collect();
    all.sort_by_key(|font| font.name.to_lowercase());
    SystemFonts { all }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));
    let builder = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    let app = builder
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            commands::auth::open_login_window,
            commands::backend::backend_info,
            commands::backend::restart_backend,
            commands::fonts::list_system_fonts,
            commands::llm::llm_chat_completion,
            commands::mcp::mcp_config,
            commands::meta::health,
            commands::meta::voices,
            commands::meta::models_status,
            commands::collections::list_collections,
            commands::collections::get_collection,
            commands::collections::create_collection,
            commands::collections::update_collection,
            commands::collections::delete_collection,
            commands::collections::import_collection,
            commands::collections::copy_collection,
            commands::collections::enable_collection_sync,
            commands::collections::export_collection,
            commands::contents::list_contents,
            commands::contents::content_stats,
            commands::contents::get_content,
            commands::contents::create_content,
            commands::contents::update_content,
            commands::contents::delete_content,
            commands::contents::put_content_card,
            commands::contents::delete_content_card,
            commands::contents::create_content_review,
            commands::contents::record_content_practice,
            commands::reviews::review_queue,
            commands::stats::activity_for_year,
            commands::stats::dashboard_stats,
            commands::storage::switch_storage_account,
            commands::sync::sync_now,
            commands::models::start_download,
            commands::models::download_status,
            commands::media::preview_chunks,
            commands::media::synthesize,
            commands::media::synthesize_stream
        ])
        .setup(|app| {
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(error) = app.deep_link().register_all() {
                    eprintln!("[deep-link] failed to register schemes: {error}");
                }
            }
            let data_root = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let config = Arc::new(config::AppConfig::from_env(
                data_root.join("data"),
                data_root.join("models"),
            ));
            let storage = Arc::new(storage::Storage::new(config.database_path.clone()));
            if let Err(error) = storage.initialize() {
                eprintln!("[storage] failed to initialise database: {error}");
            }
            let chunker = chunker::ChunkerService::new(config.clone());
            let tts = tts::TtsService::new(config.clone());
            let downloads =
                models::DownloadManager::new(config.clone(), chunker.clone(), tts.clone());
            let state = AppState {
                config,
                storage,
                downloads: downloads.clone(),
                chunker,
                tts,
            };
            state.chunker.warm_up_in_background();
            app.manage(state);
            tauri::async_runtime::spawn(async move {
                downloads.ensure_models(None);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_, _| {});
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn try_run_mcp_stdio() -> bool {
    use std::io::{self, BufRead, Write};

    let mut args = std::env::args().skip(1);
    let Some(first) = args.next() else {
        return false;
    };
    if first != "mcp" {
        return false;
    }
    if let Some(unknown) = args.next() {
        eprintln!("未知参数：{unknown}");
        std::process::exit(2);
    }

    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("无法初始化 MCP 运行时：{error}");
            std::process::exit(1);
        }
    };
    let data_root = config::default_app_data_root();
    let config = Arc::new(config::AppConfig::from_env(
        data_root.join("data"),
        data_root.join("models"),
    ));
    let storage = Arc::new(storage::Storage::new(config.database_path.clone()));
    if let Err(error) = storage.initialize() {
        eprintln!("无法初始化本地数据库：{error}");
        std::process::exit(1);
    }
    let chunker = chunker::ChunkerService::new(config.clone());
    let tts = tts::TtsService::new(config.clone());
    let downloads = models::DownloadManager::new(config.clone(), chunker.clone(), tts.clone());
    let state = AppState {
        config,
        storage,
        downloads,
        chunker,
        tts,
    };

    let stdin = io::stdin();
    let mut stdout = io::stdout();
    let mut input = stdin.lock();
    let mut line = String::new();
    loop {
        line.clear();
        match input.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(error) => {
                eprintln!("读取 MCP 请求失败：{error}");
                std::process::exit(1);
            }
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let payload: serde_json::Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(error) => {
                let response = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": {
                        "code": -32700,
                        "message": format!("Parse error: {error}"),
                    },
                });
                if writeln!(stdout, "{response}").is_err() || stdout.flush().is_err() {
                    std::process::exit(1);
                }
                continue;
            }
        };
        let response = runtime.block_on(mcp::handle_payload(&state, payload));
        if let Some(response) = response {
            if let Err(error) = writeln!(stdout, "{response}") {
                eprintln!("写入 MCP 响应失败：{error}");
                std::process::exit(1);
            }
            if let Err(error) = stdout.flush() {
                eprintln!("刷新 MCP 响应失败：{error}");
                std::process::exit(1);
            }
        }
    }
    true
}
