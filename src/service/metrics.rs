//! Workspace measurements stay on the host. A canvas placement is only a view.
use crate::runtime::durability::{Confirm, prepare};
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path};

#[derive(Clone, Debug, serde::Deserialize, schemars::JsonSchema, clap::Subcommand)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum MetricRequest {
    /// Read current values and up to 100 recent measurements per metric.
    List,
    /// Set the current value, creating the metric if needed.
    Record {
        id: String,
        #[arg(allow_negative_numbers = true)]
        value: f64,
        /// Reuse this workspace-unique event ID when retrying a measurement.
        #[arg(long)]
        key: String,
        /// Fail if the ID already exists. Use this when creating a new metric.
        #[serde(rename = "createOnly", default)]
        #[arg(long)]
        create_only: bool,
    },
    /// Add to the current value, starting at zero for a new metric.
    Increment {
        id: String,
        #[arg(default_value_t = 1.0, allow_negative_numbers = true)]
        #[serde(default = "one")]
        value: f64,
        /// Reuse this workspace-unique event ID when retrying an increment.
        #[arg(long)]
        key: String,
    },
}

fn one() -> f64 {
    1.0
}

// Keep the newest sample indexed separately so template expansion doesn't scan history.
// Sequence, not wall time, orders concurrent updates within a single second.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS samples(
    seq INTEGER PRIMARY KEY,
    workspace TEXT NOT NULL,
    metric TEXT NOT NULL,
    event BLOB NOT NULL,
    operation TEXT NOT NULL,
    operand REAL NOT NULL,
    value REAL NOT NULL,
    at INTEGER NOT NULL,
    current INTEGER NOT NULL,
    UNIQUE(workspace, event)
);
CREATE UNIQUE INDEX IF NOT EXISTS latest ON samples(workspace, metric) WHERE current=1;
CREATE INDEX IF NOT EXISTS history ON samples(workspace, metric, seq DESC);";

type Result<T> = std::result::Result<T, String>;

fn storage(_: rusqlite::Error) -> String {
    "Metric history unavailable. Check the Factory host storage.".into()
}

// The samples table doubles as a migration marker. Create it and import the
// original store under one writer lock so concurrent startups never replay it.
// The old file is kept intact for backups and older Factory versions.
pub(crate) fn initialize(db: &mut Connection, path: &Path) -> Result<()> {
    if db.table_exists(None, c"samples").map_err(storage)? {
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage)?;
    if tx.table_exists(None, c"samples").map_err(storage)? {
        return tx.commit().map_err(storage);
    }
    tx.execute_batch(SCHEMA).map_err(storage)?;
    let legacy = path.with_file_name("metrics.sqlite3");
    let import = path.file_name() == Some("tasks.sqlite3".as_ref())
        && legacy.try_exists().map_err(super::err)?;
    if import {
        let name = legacy
            .to_str()
            .ok_or("Cannot open the old metrics database path.")?;
        tx.execute("ATTACH DATABASE ? AS legacy_metrics", [name])
            .map_err(storage)?;
        if tx
            .table_exists(Some(c"legacy_metrics"), c"samples")
            .map_err(storage)?
        {
            tx.execute_batch("INSERT INTO main.samples
                SELECT seq,workspace,metric,event,operation,operand,value,at,current FROM legacy_metrics.samples;")
                .map_err(storage)?;
        }
    }
    tx.commit().map_err(storage)?;
    if import {
        db.execute_batch("DETACH DATABASE legacy_metrics;")
            .map_err(storage)?;
    }
    Ok(())
}

fn open(project: &Path, writing: bool) -> Result<Option<Connection>> {
    let dir = super::data_directory(project)?;
    let path = dir.join("tasks.sqlite3");
    if !writing {
        // Standalone simulation can precede the first writable board open.
        for source in [path, dir.join("metrics.sqlite3")] {
            if !source.try_exists().map_err(super::err)? {
                continue;
            }
            let db = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(storage)?;
            if db.table_exists(None, c"samples").map_err(storage)? {
                return Ok(Some(db));
            }
        }
        return Ok(None);
    }
    let mut db = Connection::open(&path).map_err(storage)?;
    initialize(&mut db, &path)?;
    Ok(Some(db))
}

fn current(db: &Connection, workspace: &str) -> Result<BTreeMap<String, f64>> {
    db.prepare("SELECT metric,value FROM samples WHERE workspace=? AND current=1")
        .map_err(storage)?
        .query_map([workspace], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(storage)?
        .collect::<rusqlite::Result<_>>()
        .map_err(storage)
}

pub fn values(project: &Path, workspace: &str) -> Result<BTreeMap<String, f64>> {
    match open(project, false)? {
        Some(db) => current(&db, workspace),
        None => Ok(BTreeMap::new()),
    }
}

pub(super) fn execute(project: &Path, workspace: &str, request: MetricRequest) -> Result<Value> {
    let change = match request {
        MetricRequest::List => None,
        MetricRequest::Record {
            id,
            value,
            key,
            create_only,
        } => Some((
            id,
            value,
            key,
            if create_only { "create" } else { "record" },
        )),
        MetricRequest::Increment { id, value, key } => Some((id, value, key, "increment")),
    };
    let Some(mut db) = open(project, change.is_some())? else {
        return Ok(json!({"metrics":[]}));
    };
    if change.is_some() {
        prepare(&db, Confirm::Later).map_err(storage)?;
    }
    let tx = db
        .transaction_with_behavior(if change.is_some() {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        })
        .map_err(storage)?;
    if let Some((id, operand, key, operation)) = change {
        measure(&tx, workspace, &id, operand, &key, operation)?;
    }
    let metrics = list(&tx, workspace)?;
    tx.commit().map_err(storage)?;
    Ok(json!({"metrics":metrics}))
}

fn measure(
    tx: &Connection,
    workspace: &str,
    id: &str,
    operand: f64,
    key: &str,
    operation: &str,
) -> Result<()> {
    if id.is_empty()
        || id.len() > 96
        || !id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
    {
        return Err(
            "Use 1–96 lowercase letters, digits, underscores or hyphens for the metric ID.".into(),
        );
    }
    if key.is_empty() || key.len() > 256 || key.trim() != key || key.chars().any(char::is_control) {
        return Err("Supply a unique measurement key of 1–256 bytes without surrounding whitespace or control characters.".into());
    }
    if !operand.is_finite() {
        return Err("Metric values must be finite numbers.".into());
    }
    write_sample(tx, workspace, id, operand, &Sha256::digest(key), operation)
}

pub(crate) fn apply_linked(db: &Connection, task: &crate::runtime::Task) -> Result<()> {
    for (id, &operand) in &task.measurements {
        let link = task
            .metric_links
            .get(id)
            .ok_or_else(|| format!("Metric '{id}' is not linked to this agent."))?;
        if !matches!(link.operation.as_str(), "record" | "increment") || !operand.is_finite() {
            return Err(format!("Invalid measurement for '{id}'."));
        }
        // External keys are always 32-byte digests. A tagged 33-byte digest
        // makes this namespace disjoint even if a caller knows the task ID.
        let mut event = vec![1];
        event.extend(Sha256::digest(json!([task.id, id]).to_string()));
        write_sample(db, &task.workspace, id, operand, &event, &link.operation)
            .map_err(|error| format!("Metric '{id}': {error}"))?;
    }
    Ok(())
}

fn write_sample(
    tx: &Connection,
    workspace: &str,
    id: &str,
    operand: f64,
    event: &[u8],
    operation: &str,
) -> Result<()> {
    let replay = tx
        .query_row(
            "SELECT metric=?3 AND operation=?4 AND operand=?5
             FROM samples WHERE workspace=?1 AND event=?2",
            params![workspace, event, id, operation, operand],
            |r| r.get::<_, bool>(0),
        )
        .optional()
        .map_err(storage)?;
    match replay {
        Some(true) => return Ok(()),
        Some(false) => {
            return Err(
                "This key was already used for a different measurement in this workspace.".into(),
            );
        }
        None => {}
    }
    let prior = tx
        .query_row(
            "UPDATE samples SET current=0
             WHERE workspace=? AND metric=? AND current=1 RETURNING value",
            [workspace, id],
            |r| r.get::<_, f64>(0),
        )
        .optional()
        .map_err(storage)?;
    if operation == "create" && prior.is_some() {
        return Err(
            "This metric already exists. Select it on the canvas or choose a new ID.".into(),
        );
    }
    let value = if operation == "increment" {
        prior.unwrap_or_default() + operand
    } else {
        operand
    };
    if !value.is_finite() {
        return Err("This increment exceeds the supported metric range.".into());
    }
    tx.execute(
        "INSERT INTO samples(workspace,metric,event,operation,operand,value,at,current)
         VALUES(?,?,?,?,?,?,?,1)",
        params![
            workspace,
            id,
            event,
            operation,
            operand,
            value,
            super::now()
        ],
    )
    .map_err(storage)?;
    Ok(())
}

fn list(db: &Connection, workspace: &str) -> Result<Vec<Value>> {
    let mut query = db.prepare(
        "SELECT value,at FROM samples WHERE workspace=? AND metric=? ORDER BY seq DESC LIMIT 100"
    ).map_err(storage)?;
    let mut metrics = Vec::new();
    for (id, value) in current(db, workspace)? {
        let mut history = query
            .query_map([workspace, &id], |row| {
                Ok(json!({"value":row.get::<_,f64>(0)?, "at":row.get::<_,i64>(1)?}))
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        let mut entry = json!({"id":id,"value":value,"updated":history[0]["at"]});
        if let Some(previous) = history.get(1) {
            entry["previous"] = previous["value"].clone();
        }
        history.reverse();
        entry["history"] = Value::Array(history);
        metrics.push(entry);
    }
    Ok(metrics)
}

#[cfg(test)]
mod tests {
    use super::*;
    use MetricRequest::{Increment, List, Record};

    fn increment(key: &str, value: f64) -> MetricRequest {
        Increment {
            id: "new-pages".into(),
            value,
            key: key.into(),
        }
    }

    fn fixture() -> (tempfile::TempDir, std::path::PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("factory.yaml");
        std::fs::create_dir(root.path().join(".factory")).unwrap();
        (root, project)
    }

    #[test]
    fn reads_are_side_effect_free_and_retries_survive_reopening() {
        let (root, project) = fixture();
        assert_eq!(
            execute(&project, "seo", List).unwrap(),
            json!({"metrics":[]})
        );
        assert!(values(&project, "seo").unwrap().is_empty());
        assert!(!root.path().join(".factory/tasks.sqlite3").exists());

        let first = increment("job-1", 2.5);
        let result = execute(&project, "seo", first.clone()).unwrap();
        assert!(result["metrics"][0].get("previous").is_none());
        assert!(values(&project, "other").unwrap().is_empty());
        execute(&project, "other", increment("job-1", 50.0)).unwrap();
        let latest = execute(&project, "seo", increment("job-2", -1.0)).unwrap();
        assert_eq!(execute(&project, "seo", first).unwrap(), latest);
        assert_eq!(values(&project, "other").unwrap()["new-pages"], 50.0);
        assert_eq!(values(&project, "seo").unwrap()["new-pages"], 1.5);
        let metric = &latest["metrics"][0];
        assert_eq!(metric["previous"], 2.5);
        assert_eq!(metric["history"][0]["value"], 2.5);
        assert_eq!(metric["history"][1]["value"], 1.5);
        assert_eq!(metric["updated"], metric["history"][1]["at"]);
        assert!(execute(&project, "seo", increment("job-1", 3.0)).is_err());
        assert!(
            execute(
                &project,
                "seo",
                Record {
                    id: "new-pages".into(),
                    value: 2.5,
                    key: "job-1".into(),
                    create_only: false
                }
            )
            .is_err()
        );
        assert_eq!(execute(&project, "seo", List).unwrap(), latest);
    }

    #[test]
    fn legacy_history_imports_once_with_its_idempotency_keys() {
        let (root, project) = fixture();
        let dir = root.path().join(".factory");
        let legacy = Connection::open(dir.join("metrics.sqlite3")).unwrap();
        legacy.execute_batch(SCHEMA).unwrap();
        measure(&legacy, "seo", "new-pages", 2.0, "first", "record").unwrap();
        measure(&legacy, "seo", "new-pages", 3.0, "second", "increment").unwrap();
        drop(legacy);
        assert_eq!(values(&project, "seo").unwrap()["new-pages"], 5.0);
        assert!(!dir.join("tasks.sqlite3").exists());
        let path = dir.join("tasks.sqlite3");
        drop(crate::runtime::SqliteBoard::open(&path).unwrap());
        execute(&project, "seo", increment("second", 3.0)).unwrap();
        execute(&project, "seo", increment("third", 1.0)).unwrap();
        drop(crate::runtime::SqliteBoard::open(&path).unwrap());
        let result = execute(&project, "seo", List).unwrap();
        let metric = &result["metrics"][0];
        assert_eq!(metric["value"], 6.0);
        assert_eq!(metric["history"].as_array().unwrap().len(), 3);
        assert!(dir.join("metrics.sqlite3").exists());
    }

    #[test]
    fn stale_creation_and_invalid_numbers_cannot_overwrite_a_measurement() {
        let (_root, project) = fixture();
        let create = |key: &str| Record {
            id: "new-pages".into(),
            value: f64::MAX,
            key: key.into(),
            create_only: true,
        };
        execute(&project, "seo", create("one")).unwrap();
        execute(&project, "seo", create("one")).unwrap();
        assert!(execute(&project, "seo", create("two")).is_err());
        for invalid in [f64::INFINITY, f64::NAN, f64::MAX] {
            assert!(execute(&project, "seo", increment("two", invalid)).is_err());
        }
        assert_eq!(values(&project, "seo").unwrap()["new-pages"], f64::MAX);
        let record = serde_json::from_value(
            json!({"operation":"record","id":"new-pages","value":0,"key":"two"}),
        )
        .unwrap();
        let changed = execute(&project, "seo", record).unwrap();
        assert_eq!(changed["metrics"][0]["value"], 0.0);
        assert_eq!(
            changed["metrics"][0]["history"].as_array().unwrap().len(),
            2
        );
    }

    #[test]
    fn concurrent_increments_do_not_lose_or_double_count_measurements() {
        let (_root, project) = fixture();
        let start = std::sync::Barrier::new(8);
        std::thread::scope(|threads| {
            for i in 0..8 {
                let project = &project;
                let start = &start;
                threads.spawn(move || {
                    start.wait();
                    execute(project, "seo", increment(&format!("event-{}", i % 4), 1.0)).unwrap();
                });
            }
        });
        assert_eq!(values(&project, "seo").unwrap()["new-pages"], 4.0);
    }

    #[test]
    fn displayed_history_is_bounded_but_old_keys_remain_reserved() {
        let (_root, project) = fixture();
        let mut db = open(&project, true).unwrap().unwrap();
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        for i in 0..102 {
            measure(&tx, "seo", "new-pages", 1.0, &i.to_string(), "increment").unwrap();
        }
        tx.commit().unwrap();
        let result = execute(&project, "seo", increment("0", 1.0)).unwrap();
        let samples = result["metrics"][0]["history"].as_array().unwrap();
        assert_eq!(samples.len(), 100);
        assert_eq!(samples[0]["value"], 3.0);
        assert_eq!(samples[99]["value"], 102.0);
    }
}
