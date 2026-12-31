//! When task changes reach the disk. The choice lives in the task database, so
//! every process that writes there follows it without a restart.
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(
    Clone, Copy, Debug, Default, Eq, PartialEq, Deserialize, Serialize, JsonSchema, clap::ValueEnum,
)]
#[serde(rename_all = "lowercase")]
pub enum StorageMode {
    /// Confirm every task change on disk before continuing (default)
    #[default]
    Standard,
    /// For a Raspberry Pi or another slow disk. Confirm changes about once a
    /// minute, but confirm a task on disk before it starts
    Raspberry,
}

/// How soon one transaction must survive a power cut.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum Confirm {
    /// Follow the saved mode.
    Later,
    /// Wait for the disk in every mode. This also confirms all earlier changes.
    Now,
}

pub(crate) fn mode(db: &Connection) -> rusqlite::Result<StorageMode> {
    // A project last opened by an older version has no settings table.
    if !db.table_exists(None, c"factory_settings")? {
        return Ok(StorageMode::Standard);
    }
    let saved = db
        .query_row(
            "SELECT value FROM factory_settings WHERE name='storage'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    // Fall back to the safest behavior for a mode this version does not know.
    Ok(match saved.as_deref() {
        Some("raspberry") => StorageMode::Raspberry,
        _ => StorageMode::Standard,
    })
}

/// Call before starting a write. SQLite cannot change this inside a transaction.
/// Both settings keep the database consistent. NORMAL only skips the wait, so a
/// power cut can drop the latest transactions as a whole, never part of one.
pub(crate) fn prepare(db: &Connection, confirm: Confirm) -> rusqlite::Result<()> {
    let relaxed = confirm == Confirm::Later && mode(db)? == StorageMode::Raspberry;
    db.pragma_update(None, "synchronous", if relaxed { "NORMAL" } else { "FULL" })
}

pub(crate) fn set_mode(db: &mut Connection, mode: StorageMode) -> rusqlite::Result<()> {
    prepare(db, Confirm::Now)?;
    let name = match mode {
        StorageMode::Standard => "standard",
        StorageMode::Raspberry => "raspberry",
    };
    db.execute(
        "INSERT INTO factory_settings(name,value) VALUES ('storage',?1)
         ON CONFLICT(name) DO UPDATE SET value=excluded.value",
        params![name],
    )?;
    Ok(())
}

/// Confirm waiting changes without holding up writers. This uses its own
/// connection, and a passive checkpoint never takes the writer lock.
/// Returns false if a reader kept part of the log in use.
pub(crate) fn flush(path: &Path) -> rusqlite::Result<bool> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    if mode(&db)? == StorageMode::Standard {
        return Ok(true);
    }
    db.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |row| {
        Ok(row.get::<_, i64>(1)? == row.get::<_, i64>(2)?)
    })
}
