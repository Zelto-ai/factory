use super::{BoardProvider, Config, Result, Status, Task, TaskSource};
use crate::service::metrics;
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

// Older clients sent a deterministic key, but left the original on the active list.
// Only reconcile exact versioned matches from the old "New task required" flow.
fn migrate_replacements(db: &mut Connection) -> rusqlite::Result<()> {
    let done = |db: &Connection| {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM factory_task_migrations WHERE name='replacements_v1')",
            [],
            |row| row.get::<_, bool>(0),
        )
    };
    if done(db)? {
        return Ok(());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if done(&tx)? {
        return Ok(());
    }
    let pairs = tx.prepare(
        "SELECT old.data, fresh.id FROM factory_tasks old JOIN factory_tasks fresh
         ON fresh.workspace=old.workspace AND fresh.request_key='request:' ||
           CASE WHEN old.board='' THEN 'agent:' || old.agent ELSE 'board:' || old.board END ||
           ':fresh-' || old.id || '-' || old.version
         WHERE old.status='failed' AND fresh.board=old.board
         AND (old.board<>'' OR old.agent=fresh.agent)
         AND json_extract(fresh.data,'$.created')>=json_extract(old.data,'$.updated')
         AND (json_extract(old.data,'$.error') LIKE 'Only new tasks submitted after authorization can run.%'
              OR json_extract(old.data,'$.error')='Submit a new task after connecting T3.')"
    )?.query_map([], |row| Ok((read(row)?,row.get::<_,String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    for (mut old, id) in pairs {
        if !old.acknowledged && old.assignee.is_empty() {
            old.acknowledged = true;
            old.transition(Status::Failed, format!("Replaced by task {id}"));
            settle_row(&tx, &old)?;
            tx.execute(
                "UPDATE factory_tasks SET data=json_set(data,'$.replaces',?1)
                 WHERE workspace=?2 AND id=?3 AND json_extract(data,'$.replaces') IS NULL",
                params![old.id, old.workspace, id],
            )?;
        }
    }
    tx.execute_batch("INSERT INTO factory_task_migrations(name) VALUES ('replacements_v1')")?;
    tx.commit()
}

impl SqliteBoard {
    /// A terminal handoff displayed as Delivered must not become a new job
    /// when its board gains a first consumer. Called under the queue writer lock.
    pub(crate) fn preserve_deliveries(db: &Connection, workspace: &str, board: &str) -> Result<()> {
        let mut q = db
            .prepare(
                "SELECT rowid FROM factory_tasks
            WHERE workspace=?1 AND board=?2 AND status='queued' AND agent='' AND version=1
            AND json_extract(data,'$.parent')<>''
            AND coalesce(json_extract(data,'$.assignee'),'')=''",
            )
            .map_err(storage)?;
        let ids = q
            .query_map(params![workspace, board], |row| row.get::<_, i64>(0))
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        let mut lookup = db
            .prepare("SELECT data FROM factory_tasks WHERE rowid=?1 AND workspace=?2")
            .map_err(storage)?;
        for id in ids {
            let mut task = lookup
                .query_row(params![id, workspace], read)
                .map_err(storage)?;
            task.transition(
                Status::Delivered,
                "Delivered before this channel had a watcher",
            );
            if !settle_row(db, &task).map_err(storage)? {
                return Err("A channel delivery changed. Refresh and try again.".into());
            }
        }
        Ok(())
    }

    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        let mut db = Connection::open(path).map_err(storage)?;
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
        metrics::initialize(&mut db, path)?;
        migrate_replacements(&mut db).map_err(storage)?;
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
    fn write<T>(
        &self,
        f: impl FnOnce(&mut rusqlite::Transaction<'_>) -> rusqlite::Result<T>,
    ) -> Result<T> {
        let mut db = self.connection()?;
        let mut tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let result = f(&mut tx).map_err(storage)?;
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

    fn replace(&self, source: &TaskSource, mut task: Task, key: Option<&str>) -> Result<Task> {
        let default_key = format!("replacement:{}:{}", source.id, source.version);
        let key = key.unwrap_or(&default_key);
        if key.trim().is_empty() || key.len() > 1024 {
            return Err("Provide a nonempty request key up to 1024 bytes.".into());
        }
        self.write(|db| {
            let Some(mut old) = db
                .query_row(
                    "SELECT data FROM factory_tasks WHERE workspace=?1 AND id=?2",
                    params![task.workspace, source.id],
                    read,
                )
                .optional()?
            else {
                return Ok(Err("Unknown task in this workspace.".into()));
            };
            if old.board != task.board || (old.board.is_empty() && old.agent != task.agent) {
                return Ok(Err(
                    "A replacement must use the original board or agent.".into()
                ));
            }
            if let Some(existing) = db
                .query_row(
                    "SELECT data FROM factory_tasks WHERE workspace=?1 AND request_key=?2",
                    params![task.workspace, key],
                    read,
                )
                .optional()?
            {
                return Ok(
                    if existing.replaces == old.id
                        && existing.input == task.input
                        && old.acknowledged
                        && source.version.checked_add(1) == Some(old.version)
                    {
                        Ok(existing)
                    } else {
                        Err("That submission key is already in use.".into())
                    },
                );
            }
            if old.status != Status::Failed
                || old.acknowledged
                || old.version != source.version
                || !old.assignee.is_empty()
            {
                return Ok(Err(
                    "Failure already handled or changed. Reload the task.".into()
                ));
            }
            task.replaces.clone_from(&old.id);
            let replacement = insert(db, task, Some(key))?;
            old.acknowledged = true;
            old.transition(
                Status::Failed,
                format!("Replaced by task {}", replacement.id),
            );
            if !settle_row(db, &old)? {
                return Err(rusqlite::Error::QueryReturnedNoRows);
            }
            Ok(Ok(replacement))
        })?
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
                    count(*) FILTER (WHERE status='failed' AND coalesce(json_extract(data,'$.acknowledged'),0)=0)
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

    fn settle(&self, mut task: Task) -> Result<Task> {
        let committed = self.write(|db| {
            if task.status == Status::Completed && !task.measurements.is_empty() {
                // Fence the completion before touching metrics. On a bad measurement,
                // roll back the entire batch and replace the live claim with a failure.
                let batch = db.savepoint()?;
                if !settle_row(&batch, &task)? {
                    return Ok(false);
                }
                if let Err(error) = metrics::apply_linked(&batch, &task) {
                    batch.finish()?;
                    task = db.query_row(
                        "SELECT data FROM factory_tasks WHERE workspace=? AND id=?",
                        [&task.workspace, &task.id],
                        read,
                    )?;
                    task.fail(error);
                    return settle_row(db, &task);
                }
                batch.commit()?;
            } else if !settle_row(db, &task)? {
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

fn settle_row(db: &Connection, task: &Task) -> rusqlite::Result<bool> {
    let count = db.execute(
        "UPDATE factory_tasks SET data=?1, lease_until=NULL
         WHERE workspace=?2 AND id=?3 AND version+1=json_extract(?1, '$.version')
         AND (lease_until IS NULL OR lease_until>unixepoch())",
        params![encode(task)?, task.workspace, task.id],
    )?;
    Ok(count == 1)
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

#[cfg(test)]
mod linked_metrics {
    use super::*;
    use crate::runtime::MetricLink;

    fn claim(board: &SqliteBoard) -> Task {
        let config = Config::parse(include_bytes!("../../factory.yaml")).unwrap();
        let task = Task::new("studio", "Review this page").arrive("inbox", false, "New task");
        board.submit(task, None).unwrap();
        let mut task = board.claim(&config).unwrap().unwrap();
        for (id, op, value) in [("clicks", "record", 3.0), ("pages", "increment", 2.0)] {
            task.metric_links.insert(
                id.into(),
                MetricLink {
                    operation: op.into(),
                    guidance: String::new(),
                },
            );
            task.measurements.insert(id.into(), value);
        }
        task.transition(Status::Completed, "Report");
        task
    }

    #[test]
    fn handoff_failure_rolls_back_linked_metrics_and_replay_cannot_duplicate() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join(".factory");
        std::fs::create_dir(&dir).unwrap();
        let project = root.path().join("factory.yaml");
        let path = dir.join("tasks.sqlite3");
        let db = SqliteBoard::open(&path).unwrap();
        let done = claim(&db);
        db.connection()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER reject_handoff BEFORE INSERT ON factory_tasks
             BEGIN SELECT RAISE(ABORT, 'handoff unavailable'); END;",
            )
            .unwrap();
        assert!(db.settle(done.clone()).is_err());
        assert_eq!(db.task("studio", &done.id).unwrap().status, Status::Running);
        assert!(metrics::values(&project, "studio").unwrap().is_empty());
        db.connection()
            .unwrap()
            .execute_batch("DROP TRIGGER reject_handoff")
            .unwrap();
        db.settle(done.clone()).unwrap();
        drop(db);
        let db = SqliteBoard::open(&path).unwrap();
        assert!(db.settle(done.clone()).is_err());
        assert_eq!(db.tasks().unwrap().len(), 2);
        let actual = metrics::values(&project, "studio").unwrap();
        assert_eq!(actual["clicks"], 3.0);
        assert_eq!(actual["pages"], 2.0);
        assert!(metrics::values(&project, "sandbox").unwrap().is_empty());
    }

    #[test]
    fn overflow_fails_the_claim_without_any_partial_writes_or_successors() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join(".factory");
        std::fs::create_dir(&dir).unwrap();
        let project = root.path().join("factory.yaml");
        let db = SqliteBoard::open(dir.join("tasks.sqlite3")).unwrap();
        let mut first = claim(&db);
        first.measurements.insert("pages".into(), f64::MAX);
        db.settle(first).unwrap();
        let mut second = claim(&db);
        second.measurements.insert("pages".into(), f64::MAX);
        second.measurements.insert("clicks".into(), 42.0);
        let version = second.version;
        let failed = db.settle(second).unwrap();
        assert_eq!(failed.status, Status::Failed);
        assert_eq!(failed.version, version);
        assert!(failed.error.contains("pages"));
        assert!(!failed.history.iter().any(|e| e.status == Status::Completed));
        assert_eq!(db.tasks().unwrap().len(), 3);
        let actual = metrics::values(&project, "studio").unwrap();
        assert_eq!(actual["clicks"], 3.0);
        assert_eq!(actual["pages"], f64::MAX);
    }
}
