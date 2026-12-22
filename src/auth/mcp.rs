//! Remote MCP keys are separate from browser sessions and only authorize the
//! routine tools. Return the raw value exactly once, never in a list or log.
use super::{Auth, Result, digest, random_id, storage};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

#[derive(Clone, Debug, serde::Deserialize, schemars::JsonSchema, clap::Subcommand)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum McpAccess {
    /// Show active keys, their permissions and expiry, without their tokens
    List,
    /// Issue a private 30-day bearer token for /api/v1/mcp
    Create {
        /// Also allow saving new paused schedules in the selected workspace
        #[arg(long)]
        #[serde(default)]
        write: bool,
    },
    /// Immediately invalidate this workspace's key by ID
    Revoke { id: String },
}

impl Auth {
    pub(crate) fn mcp_access(&self, workspace: &str, request: McpAccess) -> Result<Value> {
        if matches!(request, McpAccess::Create { .. }) && !self.initialized()? {
            return Err("Create a Factory owner account before issuing remote MCP keys.".into());
        }
        self.write(|db| {
            db.execute("DELETE FROM mcp_keys WHERE expires <= unixepoch()", [])
                .map_err(storage)?;
            let mut result = json!({"path":"/api/v1/mcp","workspace":workspace});
            match request {
                McpAccess::List => {}
                McpAccess::Create { write } => {
                    let token = format!("fmcp_{}", random_id());
                    let id = random_id();
                    db.execute(
                        "INSERT INTO mcp_keys(id,workspace,token_hash,can_write,expires)
                         VALUES(?1,?2,?3,?4,unixepoch('now','+30 days'))",
                        params![id, workspace, digest(&token), write],
                    )
                    .map_err(storage)?;
                    result["token"] = json!(token);
                    result["id"] = json!(id);
                }
                McpAccess::Revoke { id } => {
                    let removed = db
                        .execute(
                            "DELETE FROM mcp_keys WHERE workspace=?1 AND id=?2",
                            params![workspace, id],
                        )
                        .map_err(storage)?;
                    if removed != 1 {
                        return Err("MCP key not found in this workspace.".into());
                    }
                }
            }
            let mut stmt = db
                .prepare(
                    "SELECT id,can_write,expires,last_seen,last_discovery FROM mcp_keys
                 WHERE workspace=?1 ORDER BY rowid DESC",
                )
                .map_err(storage)?;
            let keys = stmt
                .query_map([workspace], |r| {
                    Ok(json!({
                        "id": r.get::<_,String>(0)?,
                        "write": r.get::<_,bool>(1)?,
                        "expires": r.get::<_,i64>(2)?,
                        "lastSeen": r.get::<_,Option<i64>>(3)?,
                        "lastDiscovery": r.get::<_,Option<i64>>(4)?
                    }))
                })
                .map_err(storage)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(storage)?;
            result["keys"] = Value::Array(keys);
            Ok(result)
        })
    }

    pub fn mcp_scope(&self, token: &str) -> Result<Option<McpScope>> {
        if !token.starts_with("fmcp_") || token.len() != 69 {
            return Ok(None);
        }
        self.lock()?
            .query_row(
                "UPDATE mcp_keys SET last_seen=unixepoch()
             WHERE token_hash=?1 AND expires>unixepoch() RETURNING id,workspace,can_write",
                [digest(token)],
                |r| {
                    Ok(McpScope {
                        id: r.get(0)?,
                        workspace: r.get(1)?,
                        write: r.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(storage)
    }

    pub fn record_mcp_discovery(&self, scope: &McpScope) -> Result<()> {
        self.lock()?
            .execute(
                "UPDATE mcp_keys SET last_discovery=unixepoch() WHERE id=?1 AND workspace=?2",
                params![scope.id, scope.workspace],
            )
            .map_err(storage)?;
        Ok(())
    }
}

#[derive(Clone)]
pub struct McpScope {
    id: String,
    pub workspace: String,
    pub write: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keys_are_private_scoped_and_expire_across_restarts() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("auth.sqlite3");
        let auth = Auth::open(&path).unwrap();
        let create = McpAccess::Create { write: false };
        assert!(auth.mcp_access("studio", create.clone()).is_err());
        let session = auth
            .setup("Owner", "owner@example.org", "temporary-test-password")
            .unwrap();
        let access = auth.mcp_access("studio", create).unwrap();
        let token = access["token"].as_str().unwrap();
        assert!(auth.user(token).unwrap().is_none());
        assert!(auth.mcp_scope(&session).unwrap().is_none());
        assert!(
            !auth
                .mcp_access("studio", McpAccess::List)
                .unwrap()
                .to_string()
                .contains(token)
        );
        assert!(auth.has_access("studio").unwrap());
        assert!(!auth.has_access("other").unwrap());
        drop(auth);
        assert!(
            !std::fs::read(&path)
                .unwrap()
                .windows(token.len())
                .any(|b| b == token.as_bytes())
        );
        let auth = Auth::open(&path).unwrap();
        let scope = auth.mcp_scope(token).unwrap().unwrap();
        assert_eq!(scope.workspace, "studio");
        assert!(!scope.write);
        auth.lock()
            .unwrap()
            .execute("UPDATE mcp_keys SET expires=unixepoch()", [])
            .unwrap();
        assert!(auth.mcp_scope(token).unwrap().is_none());
        assert!(!auth.has_access("studio").unwrap());
    }
}
