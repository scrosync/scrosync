//! Narrow desktop bridge commands: fixed-path SQLite, OS keychain entries, and user-chosen
//! import/export files. Every argument is validated here; the frontend is untrusted input.

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::db::{self, Db};

const KEYRING_SERVICE: &str = "dev.streamsync.desktop";
const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_SECRET_BYTES: usize = 64 * 1024;
const MAX_URL_BYTES: usize = 4096;

fn io_err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command(async)]
pub fn db_exec(state: State<'_, Db>, sql: String) -> Result<(), String> {
    let conn = state
        .0
        .lock()
        .map_err(|_| "Database lock unavailable.".to_string())?;
    db::exec(&conn, &sql)
}

#[tauri::command(async)]
pub fn db_run(state: State<'_, Db>, sql: String, params: Vec<Value>) -> Result<(), String> {
    let conn = state
        .0
        .lock()
        .map_err(|_| "Database lock unavailable.".to_string())?;
    db::run(&conn, &sql, &params)
}

#[tauri::command(async)]
pub fn db_all(state: State<'_, Db>, sql: String, params: Vec<Value>) -> Result<Vec<Value>, String> {
    let conn = state
        .0
        .lock()
        .map_err(|_| "Database lock unavailable.".to_string())?;
    db::all(&conn, &sql, &params)
}

fn checked_key(key: &str) -> Result<&str, String> {
    if key.is_empty()
        || key.len() > 128
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b':'))
    {
        return Err("Invalid secret key.".into());
    }
    Ok(key)
}

fn entry(key: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, checked_key(key)?)
        .map_err(|e| format!("Secure storage unavailable: {e}"))
}

#[tauri::command(async)]
pub fn secret_get(key: String) -> Result<Option<String>, String> {
    match entry(&key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Secure storage error: {e}")),
    }
}

#[tauri::command(async)]
pub fn secret_set(key: String, value: String) -> Result<(), String> {
    if value.len() > MAX_SECRET_BYTES {
        return Err("Secret is too large.".into());
    }
    entry(&key)?
        .set_password(&value)
        .map_err(|e| format!("Secure storage error: {e}"))
}

#[tauri::command(async)]
pub fn secret_delete(key: String) -> Result<(), String> {
    match entry(&key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Secure storage error: {e}")),
    }
}

fn checked_file_name(name: &str) -> Result<&str, String> {
    if name.is_empty()
        || name.len() > 128
        || name.starts_with('.')
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err("Invalid file name.".into());
    }
    Ok(name)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    name: String,
    text: String,
}

#[tauri::command(async)]
pub fn pick_text_file(app: AppHandle) -> Result<Option<TextFile>, String> {
    use tauri_plugin_dialog::DialogExt;

    let picked = app
        .dialog()
        .file()
        .set_title("Choose a history file")
        .add_filter("History files", &["json", "csv"])
        .add_filter("All files", &["*"])
        .blocking_pick_file();
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file
        .into_path()
        .map_err(|_| "Unsupported file location.".to_string())?;
    let meta = std::fs::metadata(&path).map_err(io_err)?;
    if !meta.is_file() {
        return Err("Choose a file, not a folder.".into());
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err("File is larger than 50 MB.".into());
    }
    let text =
        std::fs::read_to_string(&path).map_err(|e| format!("Could not read file as text: {e}"))?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "File has no usable name.".to_string())?
        .to_string();
    Ok(Some(TextFile { name, text }))
}

#[tauri::command(async)]
pub fn save_text_file(app: AppHandle, name: String, text: String) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;

    let name = checked_file_name(&name)?;
    if text.len() as u64 > MAX_FILE_BYTES {
        return Err("File is larger than 50 MB.".into());
    }
    let picked = app
        .dialog()
        .file()
        .set_title("Save file")
        .set_file_name(name)
        .blocking_save_file();
    let Some(file) = picked else {
        return Ok(());
    };
    let path = file
        .into_path()
        .map_err(|_| "Unsupported file location.".to_string())?;
    std::fs::write(&path, text.as_bytes()).map_err(io_err)
}

#[tauri::command(async)]
pub fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    if url.len() > MAX_URL_BYTES {
        return Err("Link is too long.".into());
    }
    let parsed = url::Url::parse(&url).map_err(|_| "Invalid link.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https" | "stremio") {
        return Err("Unsupported link scheme.".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("Could not open link: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_keys_and_file_names() {
        assert!(checked_key("refreshToken").is_ok());
        assert!(checked_key("secret:tmdbToken").is_ok());
        assert!(checked_key("").is_err());
        assert!(checked_key("../other").is_err());
        assert!(checked_file_name("streamsync-2026-12-21.json").is_ok());
        assert!(checked_file_name("../escape.json").is_err());
        assert!(checked_file_name(".hidden").is_err());
        assert!(checked_file_name("a/b.json").is_err());
    }
}
