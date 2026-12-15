use super::{BoardProvider, Config, Result, Task};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params, types::Type};
use std::{
    collections::HashSet,
    path::Path,
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};

// Active workers renew periodically. A stopped worker cannot publish
// after its lease, and a lost external command needs an explicit retry.
const LEASE_SECS: i64 = 150;

pub struct SqliteBoard {
    db: Mutex<Connection>,
    instance: String,
}

fn storage(error: rusqlite::Error) -> String {
    format!("Board storage: {error}")
}

fn read(row: &Row<'_>) -> rusqlite::Result<Task> {
    let mut task: Task = serde_json::from_str(row.get_ref(0)?.as_str()?)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(0, Type::Text, Box::new(e)))?;
    // Older tasks have no persisted references. Derive them without rewriting history.
    if task.input_artifacts.is_empty() {
        task.input_artifacts = super::artifacts::detect(&task.input);
    }
    if task.artifacts.is_empty() && !task.agent.is_empty() {
        task.artifacts = super::artifacts::detect(&task.output);
    }
    Ok(task)
}

fn encode(task: &Task) -> rusqlite::Result<String> {
    serde_json::to_string(task).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
}

fn insert(db: &Connection, mut task: Task, key: Option<&str>) -> rusqlite::Result<Task> {
    task.id = db.query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))?;
    db.execute(
        "INSERT INTO factory_tasks(data,request_key) VALUES (?1,?2)",
        params![encode(&task)?, key],
    )?;
    Ok(task)
}

impl SqliteBoard {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let db = Connection::open(path).map_err(storage)?;
        let timeout = Duration::from_secs(5);
        db.busy_timeout(timeout).map_err(storage)?;
        // Concurrent first opens can both hold read locks while switching to
        // WAL. SQLite may skip the busy handler for this lock upgrade. Retry
        // only that idempotent setup step, never a submission or a decision.
        let started = Instant::now();
        while let Err(error) = db.execute_batch("PRAGMA journal_mode=WAL;") {
            if error.sqlite_error_code() != Some(rusqlite::ErrorCode::DatabaseBusy)
                || started.elapsed() >= timeout
            {
                return Err(storage(error));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        db.execute_batch(include_str!("schema.sql"))
            .map_err(storage)?;
        Self::from_connection(db)
    }

    pub(super) fn inspect(path: &Path) -> Result<Self> {
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(storage)?;
        Self::from_connection(db)
    }

    fn from_connection(db: Connection) -> Result<Self> {
        // Counters are local to this connection. A restart must invalidate
        // validators issued before the new connection opened.
        let instance = db
            .query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))
            .map_err(storage)?;
        Ok(Self {
            db: Mutex::new(db),
            instance,
        })
    }

    fn connection(&self) -> Result<MutexGuard<'_, Connection>> {
        self.db
            .lock()
            .map_err(|_| "Board storage lock was poisoned.".into())
    }

    // IMMEDIATE serializes the read-modify-write even across separate CLI and
    // server processes. Never run an agent or await network I/O inside it.
    fn write<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T> {
        let mut db = self.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let result = f(&tx).map_err(storage)?;
        tx.commit().map_err(storage)?;
        Ok(result)
    }
}

impl BoardProvider for SqliteBoard {
    fn revision(&self) -> Result<Option<String>> {
        let db = self.connection()?;
        // data_version tracks commits from other connections only. The
        // complementary total_changes counter covers this connection's writes.
        let external: i64 = db
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .map_err(storage)?;
        Ok(Some(format!(
            "{}:{external}:{}",
            self.instance,
            db.total_changes()
        )))
    }

    fn submit(&self, task: Task, key: Option<&str>) -> Result<Task> {
        if key.is_some_and(|k| k.trim().is_empty() || k.len() > 1024) {
            return Err("Provide a nonempty request key up to 1024 bytes.".into());
        }
        self.write(|db| {
            if let Some(key) = key
                && let Some(existing) = db
                    .query_row(
                        "SELECT data FROM factory_tasks WHERE workspace=?1 AND request_key=?2",
                        params![task.workspace, key],
                        read,
                    )
                    .optional()?
            {
                return Ok(existing);
            }
            insert(db, task, key)
        })
    }

    fn tasks(&self) -> Result<Vec<Task>> {
        self.connection()?
            .prepare("SELECT data FROM factory_tasks ORDER BY rowid DESC")
            .map_err(storage)?
            .query_map([], read)
            .map_err(storage)?
            .collect::<rusqlite::Result<_>>()
            .map_err(storage)
    }

    fn task(&self, workspace: &str, id: &str) -> Result<Task> {
        self.connection()?
            .query_row(
                "SELECT data FROM factory_tasks WHERE workspace=?1 AND id=?2",
                [workspace, id],
                read,
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(|| "Unknown task in this workspace.".into())
    }

    fn summary(&self, workspace: &str) -> Result<super::QueueSummary> {
        self.connection()?
            .query_row(
                "SELECT count(*) FILTER (WHERE status='review'),
                    count(*) FILTER (WHERE status='answer'),
                    count(*) FILTER (WHERE status='failed')
             FROM factory_tasks WHERE workspace=?1",
                [workspace],
                |row| {
                    Ok(super::QueueSummary {
                        review: row.get(0)?,
                        answer: row.get(1)?,
                        failed: row.get(2)?,
                    })
                },
            )
            .map_err(storage)
    }

    fn paused(&self) -> Result<Vec<String>> {
        self.connection()?
            .prepare("SELECT workspace FROM paused_workspaces ORDER BY workspace")
            .map_err(storage)?
            .query_map([], |row| row.get(0))
            .map_err(storage)?
            .collect::<rusqlite::Result<_>>()
            .map_err(storage)
    }

    fn set_paused(&self, workspace: &str, paused: bool) -> Result<()> {
        let sql = if paused {
            "INSERT OR IGNORE INTO paused_workspaces(workspace) VALUES (?1)"
        } else {
            "DELETE FROM paused_workspaces WHERE workspace=?1"
        };
        self.connection()?
            .execute(sql, [workspace])
            .map_err(storage)?;
        Ok(())
    }

    fn claim(&self, config: &Config) -> Result<Option<Task>> {
        self.claim_or_resume(config, &|_| false)
    }

    fn claim_or_resume(
        &self,
        config: &Config,
        can_resume: &dyn Fn(&Task) -> bool,
    ) -> Result<Option<Task>> {
        self.write(|db| {
            let task = if let Some(resumed) = expire(db, config, can_resume)? {
                resumed
            } else if let Some(queued) = next(db, config)? {
                queued
            } else {
                return Ok(None);
            };
            db.execute(
                "UPDATE factory_tasks SET data=?1, lease_until=unixepoch()+?2 WHERE id=?3",
                params![encode(&task)?, LEASE_SECS, task.id],
            )?;
            Ok(Some(task))
        })
    }

    fn renew(&self, task: &Task) -> Result<()> {
        let count=self.connection()?.execute(
            "UPDATE factory_tasks SET lease_until=unixepoch()+?1
             WHERE workspace=?2 AND id=?3 AND version=?4 AND status='running' AND lease_until>unixepoch()",
             params![LEASE_SECS,task.workspace,task.id, i64::try_from(task.version).map_err(|_| "Invalid task version.")?]
        ).map_err(storage)?;
        if count != 1 {
            return Err("Lost the task claim. Inspect the provider before retrying.".into());
        }
        Ok(())
    }

    fn settle(&self, task: Task) -> Result<Task> {
        let committed = self.write(|db| {
            let count = db.execute(
                "UPDATE factory_tasks SET data=?1, lease_until=NULL
                 WHERE workspace=?2 AND id=?3 AND version+1=json_extract(?1, '$.version')
                 AND (lease_until IS NULL OR lease_until>unixepoch())",
                params![encode(&task)?, task.workspace, task.id],
            )?;
            if count == 0 {
                return Ok(false);
            }
            for successor in task.successors() {
                insert(db, successor, None)?;
            }
            Ok(true)
        })?;
        if !committed {
            return Err("Stale task version or expired claim. Reload the task.".into());
        }
        Ok(task)
    }
}

fn expire(
    db: &Connection,
    config: &Config,
    can_resume: &dyn Fn(&Task) -> bool,
) -> rusqlite::Result<Option<Task>> {
    let expired = db
        .prepare(
            "SELECT data FROM factory_tasks WHERE status='running' AND lease_until<=unixepoch()
             ORDER BY lease_until, rowid",
        )?
        .query_map([], read)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut resume = None;
    for mut task in expired {
        if config.workspace(&task.workspace).is_err() {
            continue;
        }
        if task
            .snapshot
            .as_ref()
            .is_some_and(|a| a.provider == "t3-connect")
        {
            // Claim at most one existing run. Leave other receipts available
            // for the next worker, never handing out a lease nobody will own.
            if resume.is_some() {
                continue;
            }
            if can_resume(&task) {
                task.transition(super::Status::Running, "Reconnecting to T3 Code");
                resume = Some(task);
                continue;
            }
        }
        task.fail("Worker lease expired. Check for external side effects before retrying.".into());
        db.execute(
            "UPDATE factory_tasks SET data=?1, lease_until=NULL WHERE id=?2",
            params![encode(&task)?, task.id],
        )?;
    }
    Ok(resume)
}

fn next(db: &Connection, config: &Config) -> rusqlite::Result<Option<Task>> {
    let busy = db
        .prepare("SELECT workspace, agent FROM factory_tasks WHERE status='running'")?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<HashSet<_>>>()?;

    // Check the head of each queue, so a board without a worker never blocks
    // unrelated tasks. An assigned run can only return to that same agent.
    let mut statement = db.prepare(
        "SELECT workspace, board, agent, MIN(rowid) FROM factory_tasks
         WHERE status='queued' AND workspace NOT IN (SELECT workspace FROM paused_workspaces)
         GROUP BY workspace, board, agent ORDER BY MIN(rowid)",
    )?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let workspace: String = row.get(0)?;
        let board: String = row.get(1)?;
        let assigned: String = row.get(2)?;
        let Ok(ws) = config.workspace(&workspace) else {
            continue;
        };
        for factory in &ws.factories {
            for agent in &factory.agents {
                let eligible = if assigned.is_empty() {
                    agent.watches.contains(&board)
                } else {
                    assigned == agent.id
                };
                if !eligible
                    || !agent.enabled
                    || busy.contains(&(workspace.clone(), agent.id.clone()))
                {
                    continue;
                }
                let mut task = db.query_row(
                    "SELECT data FROM factory_tasks WHERE rowid=?1",
                    [row.get::<_, i64>(3)?],
                    read,
                )?;
                task.start(ws, &factory.id, agent);
                return Ok(Some(task));
            }
        }
    }
    Ok(None)
}
