//! Workspace opt-in for host-managed agent CLIs. Keep the connection outside
//! the portable definition and bind canvas grants to this connection's lifetime.
use super::{ConnectionOperation, Service, chat_provider, grants::Store};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

const PRIVATE: &str = "Cannot access the private agent connection. Check HOME and its permissions.";

#[derive(Clone, Copy, Debug, Deserialize, schemars::JsonSchema, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Cursor,
    Orca,
    Hermes,
}

impl Provider {
    const ALL: [Self; 3] = [Self::Cursor, Self::Orca, Self::Hermes];
    pub(super) fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|p| p.id() == id)
    }
    fn id(self) -> &'static str {
        match self {
            Self::Cursor => "cursor",
            Self::Orca => "orca",
            Self::Hermes => "hermes",
        }
    }
    fn file(self, store: &Store, workspace: &str) -> PathBuf {
        let key = hex::encode(Sha256::digest(json!([workspace, self.id()]).to_string()));
        store.directory.join(format!("connection-{key}.json"))
    }
    fn target(self) -> String {
        // Changing the operator-selected worktree requires a fresh connection.
        let path = if matches!(self, Self::Orca) {
            chat_provider::agents::orca_worktree()
        } else {
            None
        };
        hex::encode(Sha256::digest(json!([self.id(), path]).to_string()))
    }
    pub(super) fn generation(
        self,
        store: &Store,
        workspace: &str,
    ) -> Result<Option<String>, String> {
        let file = self.file(store, workspace);
        match fs::symlink_metadata(&file) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Ok(meta) if meta.is_file() && meta.len() < 1024 => {}
            _ => return Err(PRIVATE.into()),
        }
        store.private_dir()?;
        let saved: Connection =
            serde_json::from_slice(&fs::read(file).map_err(|_| PRIVATE)?).map_err(|_| PRIVATE)?;
        Ok((saved.target == self.target()).then_some(saved.generation))
    }
    pub(super) fn connect(self, store: &Store, workspace: &str) -> Result<(), String> {
        if self.generation(store, workspace)?.is_some() {
            return Ok(());
        }
        store.private_dir()?;
        let record = Connection {
            target: self.target(),
            generation: hex::encode(rand::random::<[u8; 16]>()),
        };
        let mut file = tempfile::NamedTempFile::new_in(&store.directory).map_err(|_| PRIVATE)?;
        file.write_all(&serde_json::to_vec(&record).map_err(|_| PRIVATE)?)
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| PRIVATE)?;
        file.persist(self.file(store, workspace))
            .map_err(|_| PRIVATE)?;
        Ok(())
    }
    pub(super) fn disconnect(self, store: &Store, workspace: &str) -> Result<(), String> {
        store.private_dir()?;
        match fs::remove_file(self.file(store, workspace)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            _ => Err(PRIVATE.into()),
        }
    }
}
#[derive(Deserialize, Serialize)]
struct Connection {
    target: String,
    generation: String,
}

pub(super) fn require(project: &Path, workspace: &str, id: &str) -> Result<(), String> {
    if let Some(provider) = Provider::from_id(id)
        && provider
            .generation(&Store::host(project)?, workspace)?
            .is_none()
    {
        return Err(format!("Connect {provider:?} in workspace settings first."));
    }
    Ok(())
}

impl Service {
    pub(super) fn connected_agents(&self, workspace: &str) -> Vec<&'static str> {
        Provider::ALL
            .into_iter()
            .filter(|p| require(&self.path, workspace, p.id()).is_ok())
            .map(Provider::id)
            .collect()
    }

    pub(super) fn agent_connection(
        &self,
        workspace: &str,
        provider: Provider,
        operation: ConnectionOperation,
    ) -> Result<Value, String> {
        self.config()?.workspace(workspace)?;
        let store = Store::host(&self.path)?;
        if matches!(operation, ConnectionOperation::Disconnect) {
            let _guard = self.edit_lock()?;
            self.config()?.workspace(workspace)?;
            provider.disconnect(&store, workspace)?;
        }
        let mut row = chat_provider::probe_agent(provider.id())?;
        if matches!(operation, ConnectionOperation::Connect) {
            if row["available"] != true {
                return Err(row["detail"]
                    .as_str()
                    .unwrap_or("Agent unavailable.")
                    .to_owned());
            }
            let _guard = self.edit_lock()?;
            self.config()?.workspace(workspace)?;
            provider.connect(&store, workspace)?;
        }
        row["connected"] = json!(provider.generation(&store, workspace)?.is_some());
        Ok(row)
    }
}
