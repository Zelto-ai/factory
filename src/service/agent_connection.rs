//! Workspace opt-in for host-managed agents. Keep the connection outside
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
    Pi,
}

impl Provider {
    const ALL: [Self; 4] = [Self::Pi, Self::Cursor, Self::Orca, Self::Hermes];
    pub(super) fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|p| p.id() == id)
    }
    fn id(self) -> &'static str {
        match self {
            Self::Pi => "pi",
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
        Ok(self.read(store, workspace)?.map(|c| c.generation))
    }
    fn read(self, store: &Store, workspace: &str) -> Result<Option<Connection>, String> {
        let file = self.file(store, workspace);
        match fs::symlink_metadata(&file) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Ok(meta) if meta.is_file() && meta.len() < 8192 => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if matches!(self, Self::Pi) && meta.permissions().mode() & 0o077 != 0 {
                        return Err(PRIVATE.into());
                    }
                }
            }
            _ => return Err(PRIVATE.into()),
        }
        store.private_dir()?;
        let saved: Connection =
            serde_json::from_slice(&fs::read(file).map_err(|_| PRIVATE)?).map_err(|_| PRIVATE)?;
        Ok((saved.target == self.target()).then_some(saved))
    }
    pub(super) fn connect(
        self,
        store: &Store,
        workspace: &str,
        api_key: Option<PiKey>,
    ) -> Result<(), String> {
        if let Some(saved) = self.read(store, workspace)? {
            if saved.api_key != api_key {
                return Err("Disconnect Pi before changing its model service or key.".into());
            }
            return Ok(());
        }
        store.private_dir()?;
        let record = Connection {
            api_key,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    api_key: Option<PiKey>,
}

#[derive(Serialize, Deserialize, PartialEq)]
pub struct PiKey(pub String);

impl std::fmt::Debug for PiKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[redacted]")
    }
}

pub(super) fn pi_key(project: &Path, workspace: &str) -> Result<Option<PiKey>, String> {
    Ok(Provider::Pi
        .read(&Store::host(project)?, workspace)?
        .ok_or("Connect Pi in workspace settings first.")?
        .api_key)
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

    pub(super) fn model_providers(&self, workspace: &str) -> Result<Value, String> {
        let connected = self.connected_agents(workspace);
        let mut providers = chat_provider::providers(&connected)?;
        chat_provider::subscription::add_profiles(workspace, &mut providers);
        if connected.contains(&"pi") {
            let mut row = chat_provider::pi::probe(pi_key(&self.path, workspace)?.is_some());
            row["connected"] = json!(true);
            providers
                .as_array_mut()
                .ok_or("Invalid provider list.")?
                .push(row);
        }
        Ok(providers)
    }

    pub(super) fn agent_connection(
        &self,
        workspace: &str,
        provider: Provider,
        operation: ConnectionOperation,
        api_key: Option<PiKey>,
    ) -> Result<Value, String> {
        if let Some(PiKey(key)) = &api_key
            && (!matches!(
                (provider, operation),
                (Provider::Pi, ConnectionOperation::Connect)
            ) || key.is_empty()
                || key.len() > 4096
                || !key.bytes().all(|b| b.is_ascii_graphic()))
        {
            return Err("Use a valid OpenRouter API key only when connecting Pi.".into());
        }
        self.config()?.workspace(workspace)?;
        let store = Store::host(&self.path)?;
        if matches!(operation, ConnectionOperation::Disconnect) {
            let _guard = self.edit_lock()?;
            self.config()?.workspace(workspace)?;
            provider.disconnect(&store, workspace)?;
        }
        let mut row = if matches!(provider, Provider::Pi) {
            let cloud = api_key.is_some()
                || provider
                    .read(&store, workspace)?
                    .is_some_and(|c| c.api_key.is_some());
            chat_provider::pi::probe(cloud)
        } else {
            chat_provider::probe_agent(provider.id())?
        };
        if matches!(operation, ConnectionOperation::Connect) {
            if row["available"] != true {
                return Err(row["detail"]
                    .as_str()
                    .unwrap_or("Agent unavailable.")
                    .to_owned());
            }
            let _guard = self.edit_lock()?;
            self.config()?.workspace(workspace)?;
            provider.connect(&store, workspace, api_key)?;
        }
        row["connected"] = json!(provider.generation(&store, workspace)?.is_some());
        Ok(row)
    }
}
