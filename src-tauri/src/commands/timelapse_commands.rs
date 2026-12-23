//! Camera recordings are local files. All writes share the reset epoch and mutex.
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::{fs::{self, OpenOptions}, io::{Seek, SeekFrom, Write}, path::{Path, PathBuf}, sync::Mutex};
use tauri::{ipc::{InvokeBody, Request}, Manager};

static MEDIA_LOCK: Mutex<()> = Mutex::new(());
fn file_name(value: &Value) -> Result<&str, String> {
    validate_name(value["name"].as_str().ok_or("missing file name")?)
}
fn validate_name(name: &str) -> Result<&str, String> {
    let stem = name.strip_suffix(".mp4").or_else(|| name.strip_suffix(".webm")).ok_or("invalid video extension")?;
    if stem.is_empty() || stem.len() > 120 || !stem.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') { return Err("invalid video name".into()); }
    Ok(name)
}
fn media_generation(name: &str) -> i64 {
    name.rsplit_once('.').and_then(|(stem, _)| stem.rsplit_once("-g"))
        .and_then(|(_, generation)| generation.parse::<u32>().ok()).map(i64::from).unwrap_or(0)
}

fn remove_older_files(directory: &Path, generation: i64) -> Result<(), String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        if media_generation(&entry.file_name().to_string_lossy()) < generation {
            fs::remove_file(entry.path()).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
fn execute(root: &Path, downloads: &Path, operation: &str, payload: Value) -> Result<Value, String> {
    execute_with_destination(root, downloads, operation, payload, false)
}
fn store_state(db: &Connection) -> Result<(i64, i64, i64), String> {
    db.query_row("SELECT epoch,cutoff,finished FROM meta JOIN cleanup USING(id) WHERE id=1", [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).map_err(|e| e.to_string())
}
fn check_write(epoch: i64, cutoff: i64, incoming: Option<i64>, generation: i64) -> Result<(), String> {
    if incoming != Some(epoch) || generation < cutoff {
        return Err("コレクション初期化後の動画は保存できません".into());
    }
    Ok(())
}
fn execute_with_destination(root: &Path, downloads: &Path, operation: &str, payload: Value, share_cache: bool) -> Result<Value, String> {
    let _guard = MEDIA_LOCK.lock().map_err(|e| e.to_string())?;
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let mut db = Connection::open(root.join("timelapse.sqlite3")).map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS clips (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY, epoch INTEGER NOT NULL);
        INSERT OR IGNORE INTO meta(id,epoch) VALUES(1,0);
        CREATE TABLE IF NOT EXISTS cleanup (id INTEGER PRIMARY KEY, cutoff INTEGER NOT NULL, finished INTEGER NOT NULL);
        INSERT OR IGNORE INTO cleanup(id,cutoff,finished) VALUES(1,0,0);").map_err(|e| e.to_string())?;
    let (epoch, cutoff, finished) = store_state(&db)?;
    let media = root.join("timelapse");
    if matches!(operation, "create" | "put") {
        let incoming = if operation == "put" { payload["clip"]["epoch"].as_i64() } else { payload["epoch"].as_i64() };
        let generation = if operation == "put" { payload["clip"]["generation"].as_i64().unwrap_or(0) } else { media_generation(file_name(&payload)?) };
        check_write(epoch, cutoff, incoming, generation)?;
    }
    match operation {
        "epoch" => Ok(json!(epoch)),
        "get" => { let data: Option<String> = db.query_row("SELECT data FROM clips WHERE id=?1", [payload["id"].as_str().unwrap_or("")], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
            data.map(|v| serde_json::from_str(&v).map_err(|e| e.to_string())).unwrap_or(Ok(Value::Null)) },
        "put" => { let clip = &payload["clip"]; let id = clip["id"].as_str().ok_or("missing clip id")?;
            db.execute("INSERT INTO clips(id,data) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data", params![id, clip.to_string()]).map_err(|e| e.to_string())?; Ok(Value::Null) },
        "create" => { fs::create_dir_all(&media).map_err(|e| e.to_string())?; fs::File::create(media.join(file_name(&payload)?)).map_err(|e| e.to_string())?; Ok(Value::Null) },
        "path" => { let path = media.join(file_name(&payload)?); if !path.is_file() { return Err("動画ファイルが見つかりません".into()); } Ok(json!(path)) },
        "remove" => { let path = media.join(file_name(&payload)?); if path.exists() { fs::remove_file(path).map_err(|e| e.to_string())?; } Ok(Value::Null) },
        "clear_before" => {
            let generation = payload["generation"].as_i64().filter(|n| *n >= 0).ok_or("invalid reset generation")?;
            if finished >= generation { return Ok(Value::Null); }
            let tx = db.transaction().map_err(|e| e.to_string())?;
            tx.execute("UPDATE cleanup SET cutoff=MAX(cutoff,?1) WHERE id=1", [generation]).map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM clips WHERE COALESCE(json_extract(data,'$.generation'),0) < ?1", [generation]).map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;

            remove_older_files(&media, generation)?;
            remove_older_files(&root.join("timelapse-shared"), generation)?;
            db.execute("UPDATE cleanup SET finished=?1 WHERE id=1", [generation]).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        },
        "clear" => {
            // Bump first: delayed recorder/export commands cannot recreate deleted files.
            db.execute("UPDATE meta SET epoch=epoch+1 WHERE id=1", []).map_err(|e| e.to_string())?;
            db.execute("DELETE FROM clips", []).map_err(|e| e.to_string())?;
            for directory in [&media, &root.join("timelapse-shared")] {
                if directory.exists() { fs::remove_dir_all(directory).map_err(|e| format!("動画の削除を再試行してください: {e}"))?; }
            }
            Ok(Value::Null)
        },
        "recover" => {
            let mut query = db.prepare("SELECT id,data FROM clips").map_err(|e| e.to_string())?;
            let rows = query.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
            for row in rows { let (id, data) = row.map_err(|e| e.to_string())?; let mut clip: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
                if clip["state"] == "recording" {
                    let name = file_name(&json!({"name":clip["file"]}))?.to_string();
                    let bytes = fs::metadata(media.join(name)).map(|m| m.len()).unwrap_or(0);
                    clip["bytes"] = json!(bytes); clip["state"] = json!(if bytes > 0 { "partial" } else { "failed" });
                    clip["error"] = json!("録画が途中で終了しました。保存できた範囲の映像です。");
                    db.execute("UPDATE clips SET data=?1 WHERE id=?2", params![clip.to_string(), id]).map_err(|e| e.to_string())?;
                }
            }
            if let Ok(entries) = fs::read_dir(&media) { for entry in entries.flatten() { if entry.file_name().to_string_lossy().starts_with("export-") { let _ = fs::remove_file(entry.path()); } } }
            Ok(Value::Null)
        },
        "deliver" => {
            let name = file_name(&payload)?;
            fs::create_dir_all(downloads).map_err(|e| e.to_string())?;
            let suffix = if name.ends_with(".mp4") { "mp4" } else { "webm" };
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis();
            let path = if share_cache {
                downloads.join(format!("PiiiN-{stamp}-g{}.{suffix}", media_generation(name)))
            } else {
                downloads.join(format!("PiiiN-{stamp}.{suffix}"))
            };
            let mut source = fs::File::open(media.join(name)).map_err(|e| e.to_string())?;
            let mut target = OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
            if let Err(error) = std::io::copy(&mut source, &mut target).and_then(|_| target.sync_all()) {
                // Only remove a file created by this export. A pre-existing path fails at create_new.
                drop(target);
                let _ = fs::remove_file(&path);
                return Err(error.to_string());
            }
            Ok(json!(path))
        },
        _ => Err("unknown timelapse operation".into())
    }
}

fn store_root(app: &tauri::AppHandle, window: &tauri::WebviewWindow, space: Option<&str>, qa: bool) -> Result<PathBuf, String> {
    if window.label() != "main" { return Err("timelapse is owned by the main window".into()); }
    let mut root = super::account_commands::profile_root(app, space)?;
    if qa {
        if !cfg!(debug_assertions) { return Err("test storage is only available in development".into()); }
        root = root.join("timelapse-qa");
    }
    Ok(root)
}

fn raw_chunk(body: &InvokeBody) -> Result<Vec<u8>, String> {
    const MAX_BYTES: usize = 512 * 1024;
    match body {
        InvokeBody::Raw(data) if data.len() <= MAX_BYTES => Ok(data.clone()),
        // Tauri serializes a Uint8Array as a byte array on its postMessage fallback.
        InvokeBody::Json(Value::Array(values)) if values.len() <= MAX_BYTES => values.iter()
            .map(|value| value.as_u64().and_then(|n| u8::try_from(n).ok()).ok_or_else(|| "invalid video byte".to_owned()))
            .collect(),
        InvokeBody::Raw(_) | InvokeBody::Json(Value::Array(_)) => Err("video writes must be bounded".into()),
        _ => Err("expected binary video data".into()),
    }
}
fn write_chunk(root: &Path, name: &str, incoming: i64, position: u64, data: &[u8]) -> Result<(), String> {
    let name = validate_name(name)?;
    let _guard = MEDIA_LOCK.lock().map_err(|e| e.to_string())?;
    // The create command initialized both SQLite and the file. Never recreate either on a late write.
    let db = Connection::open_with_flags(root.join("timelapse.sqlite3"), OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    let (epoch, cutoff, _) = store_state(&db)?;
    check_write(epoch, cutoff, Some(incoming), media_generation(name))?;
    let mut file = OpenOptions::new().write(true).open(root.join("timelapse").join(name)).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(position)).map_err(|e| e.to_string())?;
    file.write_all(data).map_err(|e| e.to_string())?;
    file.sync_data().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn timelapse_write(app: tauri::AppHandle, window: tauri::WebviewWindow, request: Request<'_>) -> Result<(), String> {
    let header = |key: &'static str| request.headers().get(key).and_then(|v| v.to_str().ok()).ok_or_else(|| format!("missing or invalid {key}"));
    let space = header("x-piiin-space")?;
    let qa = header("x-piiin-qa")?.parse::<bool>().map_err(|_| "invalid QA flag")?;
    let root = store_root(&app, &window, Some(space), qa)?;
    let name = header("x-piiin-name")?.to_owned();
    let epoch = header("x-piiin-epoch")?.parse::<i64>().map_err(|_| "invalid epoch")?;
    let position = header("x-piiin-position")?.parse::<u64>().map_err(|_| "invalid position")?;
    let data = raw_chunk(request.body())?;
    tauri::async_runtime::spawn_blocking(move || write_chunk(&root, &name, epoch, position, &data)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn timelapse_store(app: tauri::AppHandle, window: tauri::WebviewWindow, operation: String, payload: Option<Value>, qa: Option<bool>, space: Option<String>) -> Result<Value, String> {
    let root = store_root(&app, &window, space.as_deref(), qa.unwrap_or(false))?;
    #[cfg(all(target_os = "macos", feature = "mac-app-store"))]
    if operation == "deliver" || operation == "share" {
        return deliver_store_video(&app, &window, root, payload.unwrap_or(Value::Null), operation == "share").await;
    }
    let downloads = app.path().download_dir().map_err(|e| e.to_string())?;
    let share = operation == "share";
    let result = tauri::async_runtime::spawn_blocking(move || execute(&root, &downloads, if share { "deliver" } else { &operation }, payload.unwrap_or(Value::Null))).await.map_err(|e| e.to_string())??;
    if share {
        let path = result.as_str().ok_or("missing exported video")?.to_string();
        #[cfg(target_os = "macos")]
        show_video_share(&window, path.clone()).await?;
        return Ok(json!({ "path": path, "shared": cfg!(target_os = "macos") }));
    }
    Ok(result)
}

#[cfg(target_os = "macos")]
async fn show_video_share(window: &tauri::WebviewWindow, path: String) -> Result<(), String> {
    use objc2::{rc::Retained, runtime::AnyObject, AnyThread};
    use objc2_app_kit::{NSSharingServicePicker, NSWindow};
    use objc2_foundation::{NSArray, NSString, NSURL, NSRect, NSPoint, NSSize, NSRectEdge};
    thread_local! { static PICKER: std::cell::RefCell<Option<Retained<NSSharingServicePicker>>> = const { std::cell::RefCell::new(None) }; }
    let host = window.clone();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    window.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            let pointer = host.ns_window().map_err(|e| e.to_string())?;
            // Tauri owns the NSWindow; AppKit objects are used only on its main thread.
            let native = unsafe { &*pointer.cast::<NSWindow>() };
            let view = native.contentView().ok_or("missing share window")?;
            let url = NSURL::fileURLWithPath(&NSString::from_str(&path));
            let items = NSArray::<AnyObject>::from_slice(&[url.as_ref()]);
            let picker = unsafe { NSSharingServicePicker::initWithItems(NSSharingServicePicker::alloc(), &items) };
            let bounds = view.bounds();
            let anchor = NSRect::new(NSPoint::new(bounds.size.width - 100.0, 80.0), NSSize::new(32.0, 32.0));
            picker.showRelativeToRect_ofView_preferredEdge(anchor, &view, NSRectEdge::MinY);
            PICKER.with(|slot| *slot.borrow_mut() = Some(picker));
            Ok(())
        })();
        let _ = sender.send(result);
    }).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || receiver.recv().map_err(|e| e.to_string())?).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cleanup_retries_only_files_from_retired_generations() {
        let root = std::env::temp_dir().join(format!("piiin-timelapse-generation-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let downloads = root.join("downloads");
        let cache = root.join("timelapse-shared");
        let media = root.join("timelapse");
        execute(&root, &downloads, "create", json!({"name":"legacy.webm","epoch":0})).unwrap();
        execute(&root, &downloads, "put", json!({"clip":{"id":"legacy","generation":2,"epoch":0}})).unwrap();
        let delivered = execute(&root, &downloads, "deliver", json!({"name":"legacy.webm"})).unwrap();
        let old_share = execute_with_destination(&root, &cache, "deliver", json!({"name":"legacy.webm"}), true).unwrap();

        let blocking_entry = media.join("old-g2.webm");
        fs::create_dir(&blocking_entry).unwrap();
        assert!(execute(&root, &downloads, "clear_before", json!({"generation":3})).is_err());
        assert_eq!(execute(&root, &downloads, "get", json!({"id":"legacy"})).unwrap(), Value::Null);
        assert!(execute(&root, &downloads, "create", json!({"name":"late-g2.webm","epoch":0})).is_err());
        assert!(write_chunk(&root, "old-g2.webm", 0, 0, b"late").unwrap_err().contains("初期化後"));

        execute(&root, &downloads, "create", json!({"name":"new-g3.webm","epoch":0})).unwrap();
        execute(&root, &downloads, "put", json!({"clip":{"id":"new","generation":3,"epoch":0}})).unwrap();
        let new_share = execute_with_destination(&root, &cache, "deliver", json!({"name":"new-g3.webm"}), true).unwrap();
        fs::remove_dir(blocking_entry).unwrap();
        for _ in 0..2 { execute(&root, &downloads, "clear_before", json!({"generation":3})).unwrap(); }
        assert!(media.join("new-g3.webm").is_file());
        assert_eq!(execute(&root, &downloads, "get", json!({"id":"new"})).unwrap()["generation"], 3);
        assert!(!media.join("legacy.webm").exists());
        assert!(!Path::new(old_share.as_str().unwrap()).exists());
        assert!(Path::new(new_share.as_str().unwrap()).is_file());
        assert!(Path::new(delivered.as_str().unwrap()).is_file());
        assert!(execute(&root, &downloads, "cache_share", json!({"name":"new-g3.webm"})).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn missing_original_leaves_no_download() {
        let root = std::env::temp_dir().join(format!("piiin-export-{}", uuid::Uuid::new_v4()));
        let downloads = root.join("exports");
        let result = execute(&root, &downloads, "deliver", json!({"name":"missing.mp4"}));
        let empty = !downloads.exists() || fs::read_dir(downloads).unwrap().next().is_none();
        fs::remove_dir_all(root).unwrap();
        assert!(result.is_err());
        assert!(empty, "a failed download must not leave a placeholder");
    }
    #[test]
    fn deletion_rejects_stale_writes_and_keeps_external_files() {
        let root = std::env::temp_dir().join(format!("piiin-timelapse-{}", std::process::id()));
        let downloads = root.join("exports"); let _ = fs::remove_dir_all(&root);
        execute(&root, &downloads, "create", json!({"name":"test.webm","epoch":0})).unwrap();
        write_chunk(&root, "test.webm", 0, 0, &[0, 128, 255]).unwrap();
        write_chunk(&root, "test.webm", 0, 1, &[1]).unwrap();
        assert!(write_chunk(&root, "../outside.mp4", 0, 0, b"bytes").is_err());
        let path = execute(&root, &downloads, "deliver", json!({"name":"test.webm"})).unwrap();
        execute(&root, &downloads, "clear", Value::Null).unwrap();
        assert!(execute(&root, &downloads, "create", json!({"name":"late.webm","epoch":0})).is_err());
        assert!(execute(&root, &downloads, "put", json!({"clip":{"id":"late","epoch":0}})).is_err());
        assert!(write_chunk(&root, "test.webm", 0, 0, b"late").unwrap_err().contains("初期化後"));
        assert_eq!(fs::read(path.as_str().unwrap()).unwrap(), [0, 1, 255]);
        assert!(execute(&root, &downloads, "create", json!({"name":"../escape.webm","epoch":1})).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn raw_and_postmessage_video_chunks_preserve_bytes_and_enforce_the_limit() {
        assert!(raw_chunk(&InvokeBody::Raw(vec![0; 512 * 1024])).is_ok());
        assert!(raw_chunk(&InvokeBody::Raw(vec![0; 512 * 1024 + 1])).is_err());
        assert_eq!(raw_chunk(&InvokeBody::Json(json!([0, 128, 255]))).unwrap(), [0, 128, 255]);
        assert!(raw_chunk(&InvokeBody::Json(json!([256]))).is_err());
        assert!(raw_chunk(&InvokeBody::Json(json!("AA=="))).is_err());
        assert!(raw_chunk(&InvokeBody::Json(Value::Array(vec![Value::Null; 512 * 1024 + 1]))).is_err());
    }
}


#[cfg(all(target_os = "macos", feature = "mac-app-store"))]
async fn deliver_store_video(_app: &tauri::AppHandle, window: &tauri::WebviewWindow, root: std::path::PathBuf, payload: Value, share: bool) -> Result<Value, String> {
    let name = file_name(&payload)?.to_string();
    if share {
        // Keep a stable local copy while the share service reads it. Removing the
        // temporary export in the frontend must not invalidate the selected file.
        let cache = root.join("timelapse-shared");
        let path = tauri::async_runtime::spawn_blocking(move || execute_with_destination(&root, &cache, "deliver", payload, true)).await.map_err(|e| e.to_string())??;
        let path = path.as_str().ok_or("missing exported video")?.to_string();
        show_video_share(window, path.clone()).await?;
        return Ok(json!({"path":path,"shared":true}));
    }
    let extension = if name.ends_with(".mp4") { "mp4" } else { "webm" };
    let Some(target) = super::save_dialog::choose_export_destination(window, extension.into(), "動画を保存").await? else { return Ok(Value::Null); };
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = MEDIA_LOCK.lock().map_err(|e| e.to_string())?;
        let source = root.join("timelapse").join(name);
        // AppKit has already asked for replacement permission if target exists.
        // Open the source first so a missing original cannot truncate an existing file.
        use objc2_foundation::{NSData, NSDataReadingOptions, NSDataWritingOptions, NSURL, NSString};
        let source_path = fs::canonicalize(&source).map_err(|e| e.to_string())?;
        if fs::canonicalize(&target).ok().as_ref() == Some(&source_path) { return Err("元の録画ファイルと別の保存先を選んでください".to_string()); }
        let source_url = NSURL::fileURLWithPath(&NSString::from_str(&source_path.to_string_lossy()));
        let target_url = NSURL::fileURLWithPath(&NSString::from_str(&target.to_string_lossy()));
        // Memory-map the app-owned file, then let Cocoa replace the destination
        // atomically. A failed copy must not truncate an existing chosen file.
        let data = NSData::dataWithContentsOfURL_options_error(&source_url, NSDataReadingOptions::MappedIfSafe).map_err(|e| e.to_string())?;
        data.writeToURL_options_error(&target_url, NSDataWritingOptions::Atomic).map_err(|e| format!("動画を保存できませんでした: {e}"))?;
        Ok(json!(target))
    }).await.map_err(|e| e.to_string())?
}
