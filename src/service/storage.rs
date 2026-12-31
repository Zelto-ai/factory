//! Choose how soon task changes reach the disk. Any process can change this
//! for the whole project, with or without a running server.
use super::{Service, err};
use crate::runtime::{StorageMode, durability};
use rusqlite::Connection;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

/// A power cut can lose about this much recent history in the Raspberry mode.
pub const INTERVAL: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, clap::Subcommand)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    /// Show how task changes are saved to disk (default)
    Status {},
    /// Choose how soon task changes are confirmed on disk
    Mode {
        #[arg(value_enum)]
        mode: StorageMode,
    },
}

impl Service {
    pub(super) fn storage(&self, request: Request) -> Result<Value, String> {
        let mut db = Connection::open(self.directory.join("tasks.sqlite3")).map_err(err)?;
        if let Request::Mode { mode } = request {
            durability::set_mode(&mut db, mode).map_err(err)?;
        }
        let mode = durability::mode(&db).map_err(err)?;
        let wait = match mode {
            StorageMode::Standard => 0,
            StorageMode::Raspberry => INTERVAL.as_secs(),
        };
        Ok(json!({"mode":mode,"confirmSeconds":wait}))
    }

    /// Confirm recent task changes on disk. Does nothing in the standard mode.
    pub fn flush_storage(&self) -> Result<(), String> {
        // A reader can keep the log in use. The next round then finishes it.
        durability::flush(&self.directory.join("tasks.sqlite3"))
            .map(drop)
            .map_err(err)
    }
}
