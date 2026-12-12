//! Local measurement storage. Pairing is deliberately not involved in this boundary.
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{path::PathBuf, time::Duration};

fn decode(value: Option<String>) -> Result<Value, String> {
    value.map(|text| serde_json::from_str(&text).map_err(|e| e.to_string())).unwrap_or(Ok(Value::Null))
}
// A concurrent collection edit must retry after a card becomes visible to a different owner.
fn invalidate_card_view(tx: &rusqlite::Transaction<'_>, id: &str) -> rusqlite::Result<()> {
    tx.execute(
        "UPDATE work_meta SET data=json_set(data,'$.revision',revision+1), revision=revision+1
         WHERE id=1 AND EXISTS (
           SELECT 1 FROM json_each(work_meta.data,'$.cards') AS card
           WHERE card.type='object' AND json_extract(card.value,'$.measurementId')=?1
         )", [id]
    )?;
    Ok(())
}

fn execute(path: PathBuf, operation: &str, payload: Value) -> Result<Value, String> {
    if let Some(parent) = path.parent() { std::fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let mut db = Connection::open(path).map_err(|e| e.to_string())?;
    db.busy_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS work_meta (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS work_sessions (id TEXT PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS work_status ON work_sessions(status);").map_err(|e| e.to_string())?;
    let result: Result<Value, rusqlite::Error> = (|| {
        match operation {
            "list" => {
                let mut statement = db.prepare("SELECT data FROM work_sessions ORDER BY id")?;
                let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
                let mut values = Vec::new();
                for row in rows { values.push(serde_json::from_str::<Value>(&row?).map_err(|_| rusqlite::Error::InvalidQuery)?); }
                Ok(json!(values))
            },
            "hidden_card_measurements" => {
                let ids = payload["ids"].as_array().ok_or(rusqlite::Error::InvalidQuery)?;
                let owner = payload["owner"].as_str().ok_or(rusqlite::Error::InvalidQuery)?;
                // Drive primary-key lookups from the requested cards. Only IDs leave SQLite.
                let mut query = db.prepare(
                    "SELECT s.id FROM json_each(?1) AS wanted CROSS JOIN work_sessions AS s
                     WHERE s.id=wanted.value AND json_type(s.data,'$.analysis') IS NOT NULL
                       AND json_type(s.data,'$.analysis') != 'null'
                       AND json_extract(s.data,'$.analysis.ownerId') IS NOT ?2"
                )?;
                let rows = query.query_map(params![json!(ids).to_string(), owner], |row| row.get::<_, String>(0))?;
                Ok(json!(rows.collect::<Result<Vec<_>, _>>()?))
            },
            "analysis" => {
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let id = payload["id"].as_str().ok_or(rusqlite::Error::InvalidQuery)?;
                let data: String = tx.query_row("SELECT data FROM work_sessions WHERE id=?1", [id], |row| row.get(0))?;
                let mut session: Value = serde_json::from_str(&data).map_err(|_| rusqlite::Error::InvalidQuery)?;
                let owner = payload["analysis"]["ownerId"].as_str().ok_or(rusqlite::Error::InvalidQuery)?;
                if !session["analysis"].is_null() && session["analysis"]["ownerId"].as_str() != Some(owner) {
                    return Err(rusqlite::Error::InvalidQuery);
                }
                if session["analysis"]["ownerId"].as_str() != Some(owner) {
                    invalidate_card_view(&tx, id)?;
                }
                session["analysis"] = payload["analysis"].clone();
                tx.execute("UPDATE work_sessions SET data=?1 WHERE id=?2", params![session.to_string(),id])?;
                tx.commit()?; Ok(Value::Null)
            },
            "collection" => Ok(decode(db.query_row("SELECT data FROM work_meta WHERE id=1", [], |row| row.get(0)).optional()?).map_err(|_| rusqlite::Error::InvalidQuery)?),
            "session" => Ok(decode(db.query_row("SELECT data FROM work_sessions WHERE id=?1", [payload["id"].as_str().unwrap_or("")], |row| row.get(0)).optional()?).map_err(|_| rusqlite::Error::InvalidQuery)?),
            "interrupted" => {
                let mut statement = db.prepare("SELECT data FROM work_sessions WHERE status IN ('running','paused','recalibrating')")?;
                let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
                let mut values = Vec::new();
                for row in rows { values.push(serde_json::from_str::<Value>(&row?).map_err(|_| rusqlite::Error::InvalidQuery)?); }
                Ok(json!(values))
            },
            "checkpoint" => {
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let session = &payload["session"]; let id = session["id"].as_str().ok_or(rusqlite::Error::InvalidQuery)?;
                let status = session["status"].as_str().ok_or(rusqlite::Error::InvalidQuery)?;
                let previous: Option<String> = tx.query_row("SELECT status FROM work_sessions WHERE id=?1", [id], |row| row.get(0)).optional()?;
                if !matches!(previous.as_deref(), Some("completed" | "interrupted")) {
                    // Active checkpoints normally have no card yet. A legacy orphan may acquire an owner.
                    if !session["analysis"].is_null() || previous.is_some() {
                        invalidate_card_view(&tx, id)?;
                    }
                    tx.execute("INSERT INTO work_sessions(id,status,data) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data", params![id,status,session.to_string()])?;
                }
                tx.commit()?; Ok(Value::Null)
            },
            "commit" => {
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let current: Option<i64> = tx.query_row("SELECT revision FROM work_meta WHERE id=1", [], |row| row.get(0)).optional()?;
                if current != payload["revision"].as_i64() { return Ok(json!(false)); }
                if let Some(session) = payload.get("session").filter(|s| !s.is_null()) {
                    let id = session["id"].as_str().ok_or(rusqlite::Error::InvalidQuery)?;
                    let previous: Option<String> = tx.query_row("SELECT status FROM work_sessions WHERE id=?1", [id], |row| row.get(0)).optional()?;
                    if matches!(previous.as_deref(), Some("completed" | "interrupted")) { return Ok(json!(false)); }
                    tx.execute("INSERT INTO work_sessions(id,status,data) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data", params![id,session["status"].as_str().unwrap_or("completed"),session.to_string()])?;
                }
                let collection = &payload["collection"];
                tx.execute("INSERT INTO work_meta(id,revision,data) VALUES(1,?1,?2) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data", params![collection["revision"].as_i64().ok_or(rusqlite::Error::InvalidQuery)?,collection.to_string()])?;
                tx.commit()?; Ok(json!(true))
            },
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    })();
    result.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn work_database(app: tauri::AppHandle, window: tauri::WebviewWindow, operation: String, payload: Option<Value>, space: Option<String>) -> Result<Value, String> {
    if window.label() != "main" { return Err("measurement storage is owned by the main window".into()); }
    let path = super::account_commands::profile_root(&app, space.as_deref())?.join("measurements.sqlite3");
    tauri::async_runtime::spawn_blocking(move || execute(path, &operation, payload.unwrap_or(Value::Null))).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn card_visibility_reads_only_requested_owners_and_detects_concurrent_claims() {
        let path = std::env::temp_dir().join(format!("piiin-owners-{}.sqlite3", uuid::Uuid::new_v4()));
        let run = |op: &str, payload: Value| execute(path.clone(), op, payload).unwrap();
        let cards = json!([{"measurementId":"mine"},{"measurementId":"foreign"},{"measurementId":"free"},{"measurementId":"orphan"}]);
        run("commit", json!({"revision":null,"collection":{"revision":0,"cards":cards}}));
        for (id, owner) in [("mine", Some("me")), ("foreign", Some("other")), ("free", None), ("unrelated", Some("other"))] {
            let mut session = json!({"id":id, "status":"completed"});
            if let Some(owner) = owner { session["analysis"] = json!({"ownerId":owner}); }
            run("checkpoint", json!({"session":session}));
        }
        let lookup = json!({"owner":"me","ids":["mine","foreign","free","orphan"]});
        assert_eq!(run("hidden_card_measurements", lookup.clone()), json!(["foreign"]));
        let before = run("collection", Value::Null);
        run("analysis", json!({"id":"free","analysis":{"ownerId":"other"}}));
        assert_eq!(run("hidden_card_measurements", lookup), json!(["foreign","free"]));
        assert_eq!(run("commit", json!({"revision":before["revision"],"collection":before})), json!(false));
        assert_eq!(run("collection", Value::Null)["cards"], cards);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn interrupted_query_preserves_checkpoint_time_across_reopen() {
        let path = std::env::temp_dir().join(format!("piiin-checkpoint-{}.sqlite3", uuid::Uuid::new_v4()));
        let paused = json!({
            "id": "paused", "status": "paused", "checkpointAt": "2025-05-01T10:00:08.000Z",
            "elapsedMs": 5000, "focusMs": 2000
        });
        execute(path.clone(), "checkpoint", json!({ "session": paused })).unwrap();
        let pending = execute(path.clone(), "interrupted", Value::Null).unwrap();
        assert_eq!(pending, json!([paused]));
        let mut recovered = pending[0].clone();
        recovered["status"] = json!("interrupted");
        recovered["endedAt"] = recovered["checkpointAt"].clone();
        execute(path.clone(), "checkpoint", json!({ "session": recovered })).unwrap();
        assert_eq!(execute(path.clone(), "session", json!({ "id": "paused" })).unwrap(), recovered);
        assert_eq!(execute(path.clone(), "interrupted", Value::Null).unwrap(), json!([]));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn result_and_collection_are_atomic_and_reset_rejects_stale_writes() {
        let path = std::env::temp_dir().join(format!("piiin-work-{}.sqlite3", std::process::id()));
        let _ = std::fs::remove_file(&path);
        assert_eq!(execute(path.clone(), "commit", json!({"revision":null,"collection":{"revision":0,"generation":0,"cards":[]}})).unwrap(), json!(true));
        let session = json!({"id":"one","status":"completed","samples":[]});
        assert_eq!(execute(path.clone(), "commit", json!({"revision":0,"collection":{"revision":1,"generation":0,"cards":["one"]},"session":session})).unwrap(), json!(true));
        assert_eq!(execute(path.clone(), "commit", json!({"revision":1,"collection":{"revision":2,"generation":1,"cards":[]}})).unwrap(), json!(true));
        assert_eq!(execute(path.clone(), "commit", json!({"revision":1,"collection":{"revision":2,"generation":0,"cards":["one"]},"session":session})).unwrap(), json!(false));
        assert_eq!(execute(path.clone(), "session", json!({"id":"one"})).unwrap()["status"], "completed");
        let _ = std::fs::remove_file(path);
    }
}
