//! Remote MCP keys are separate from browser sessions and host credentials.
//! Return the raw value exactly once, never in a list or log.
use super::{Auth, Result, User, digest, random_id, storage};
use chrono::{DateTime, Days, Months, Utc};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

// '*' cannot be a workspace ID. Use a distinct token format too, so a
// rollback cannot authenticate a project key as a routine key or vice versa.
const PROJECT: &str = "*";
const PROJECT_PREFIX: &str = "fmcp_project_";
const ROUTINE_PREFIX: &str = "fmcp_";

// Keep the existing NOT NULL column and expiry checks readable by older
// servers. Never expose the sentinel to clients as a Unix timestamp.
const NEVER_EXPIRES: i64 = i64::MAX;

#[derive(
    Clone,
    Copy,
    Debug,
    Default,
    serde::Deserialize,
    serde::Serialize,
    schemars::JsonSchema,
    clap::ValueEnum,
)]
pub enum McpExpiry {
    #[default]
    #[serde(rename = "30d")]
    #[value(name = "30d")]
    ThirtyDays,
    #[serde(rename = "90d")]
    #[value(name = "90d")]
    NinetyDays,
    #[serde(rename = "1y")]
    #[value(name = "1y")]
    OneYear,
    #[serde(rename = "never")]
    Never,
}

impl McpExpiry {
    fn timestamp(self, issued: DateTime<Utc>) -> i64 {
        match self {
            Self::ThirtyDays => (issued + Days::new(30)).timestamp(),
            Self::NinetyDays => (issued + Days::new(90)).timestamp(),
            Self::OneYear => (issued + Months::new(12)).timestamp(),
            Self::Never => NEVER_EXPIRES,
        }
    }
}

#[derive(
    Clone, Copy, Debug, Default, serde::Deserialize, schemars::JsonSchema, clap::ValueEnum,
)]
#[serde(rename_all = "snake_case")]
pub enum McpPermission {
    #[default]
    Preview,
    Save,
    Full,
}

const MCP_PATH: &str = "/api/v1/mcp";

// Only a normalized origin is interpolated into the setup prompt. Never send
// credentials, project content, or a user-provided query to the connector.
fn grok_endpoint(input: &str) -> Result<String> {
    let error = "Enter a public HTTPS origin or the Factory MCP URL without credentials, query or fragment.";
    let input = input.trim();
    let (scheme, rest) = input.split_once("://").ok_or(error)?;
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    if !scheme.eq_ignore_ascii_case("https")
        || host.is_empty()
        || !host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b":.-[]".contains(&c))
        || !(path.is_empty() || path == &MCP_PATH[1..])
    {
        return Err(error.into());
    }
    let url = reqwest::Url::parse(input).map_err(|_| error)?;
    Ok(format!("{}{MCP_PATH}", url.origin().ascii_serialization()))
}

fn grok_setup(endpoint: &str, id: &str, permission: McpPermission) -> Value {
    let name = format!("factory-{}", &id[..10]);
    let secret = format!("FACTORY_MCP_{}", id[..10].to_ascii_uppercase());
    let (scope, tool) = match permission {
        McpPermission::Preview => ("preview only in one workspace", "factory_preview"),
        McpPermission::Save => (
            "preview and save paused routines in one workspace",
            "factory_preview",
        ),
        McpPermission::Full => (
            "owner access across all workspaces and the host",
            "factory_run",
        ),
    };
    let prompt = format!(
        "Connect this Grok Bot to Factory. Add a custom Remote HTTPS MCP connector named {name} at {endpoint} using Streamable HTTP ({scope}). Keep other connectors unchanged. \
         Request my Factory key in a secure secret card named {secret}. Bind it as the private HTTP header Authorization: Bearer ${{{secret}}} using a secret reference, never a literal placeholder. Never ask for or display the key in chat, logs, files or URLs. If a secure binding is unavailable, stop and ask me to complete the private connector header in Connect apps. \
         Discover the tools and check for factory_state, factory_design and {tool}. Call only factory_preview with cron 0 9 * * 1-5 and timezone UTC to verify access. Report the result or tell me if a new message is required. Do not edit, run agents or approve work during setup."
    );
    json!({"name":name,"endpoint":endpoint,"secretName":secret,"prompt":prompt,
        "testPrompt":format!("Use {name} to list Factory tools and call factory_preview with cron 0 9 * * 1-5 and timezone UTC. Show the next five times. Do not change anything.")})
}

#[derive(Clone, Debug, serde::Deserialize, schemars::JsonSchema, clap::Subcommand)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum McpAccess {
    /// Show active keys, their permissions and expiry, without their tokens
    List,
    /// Issue a private routine bearer token for /api/v1/mcp
    Create {
        /// Also allow saving new paused schedules in the selected workspace
        #[arg(long)]
        #[serde(default)]
        write: bool,
        /// Key lifetime. Use never for access until manual revocation
        #[arg(long, value_enum, default_value_t)]
        #[serde(default)]
        expires: McpExpiry,
    },
    /// Issue an owner key for ALL workspaces and host operations, including runs and approvals
    CreateFullControl {
        /// Key lifetime. Use never for access until manual revocation
        #[arg(long, value_enum, default_value_t)]
        #[serde(default)]
        expires: McpExpiry,
    },
    /// Issue a Grok Bot key and a separate setup prompt. Only paste setup.prompt in chat
    CreateGrokBot {
        /// HTTPS origin or full /api/v1/mcp endpoint reachable by Grok Bot
        #[arg(long)]
        origin: String,
        /// Full grants owner access to ALL workspaces and the host
        #[arg(long, value_enum, default_value_t)]
        #[serde(default)]
        permission: McpPermission,
        /// Key lifetime. Use never for access until manual revocation
        #[arg(long, value_enum, default_value_t)]
        #[serde(default)]
        expires: McpExpiry,
    },
    /// Invalidate a project key or a key for this workspace by ID
    Revoke { id: String },
}

// Only timestamps and key identities are buffered. Authorization always
// consults SQLite, including when another process has just revoked a key.
#[derive(Clone, Copy, Default, PartialEq)]
struct Activity {
    seen: i64,
    discovery: Option<i64>,
}

#[derive(Default)]
pub(crate) struct McpActivity {
    pending: Mutex<HashMap<(String, String), Activity>>,
}

impl McpActivity {
    pub(crate) fn flush(&self, open: impl FnOnce() -> Result<Auth>) -> Result<()> {
        // Leave the snapshot visible during I/O. A failed commit needs no
        // requeue, and a newer timestamp survives for the next batch.
        let batch = self.pending.lock().unwrap().clone();
        if batch.is_empty() {
            return Ok(());
        }
        open()?.write(|db| {
            let mut statement = db.prepare(
                "UPDATE mcp_keys SET last_seen=max(coalesce(last_seen,0),?3),
                   last_discovery=CASE WHEN ?4>coalesce(last_discovery,0) THEN ?4 ELSE last_discovery END
                 WHERE workspace=?1 AND id=?2 AND expires>unixepoch()
                   AND (?3>coalesce(last_seen,0) OR ?4>coalesce(last_discovery,0))"
            ).map_err(storage)?;
            for ((workspace,id), activity) in &batch {
                statement.execute(params![workspace,id,activity.seen,activity.discovery]).map_err(storage)?;
            }
            Ok(())
        })?;
        self.pending
            .lock()
            .unwrap()
            .retain(|key, value| batch.get(key) != Some(value));
        Ok(())
    }
}

impl Auth {
    pub(crate) fn mcp_access(&self, workspace: &str, request: McpAccess) -> Result<Value> {
        if !matches!(request, McpAccess::List | McpAccess::Revoke { .. }) && !self.initialized()? {
            return Err("Create a Factory owner account before issuing remote MCP keys.".into());
        }
        if matches!(request, McpAccess::List) {
            let db = self.lock()?;
            return self.mcp_keys(&db, workspace);
        }
        self.write(|db| {
            db.execute("DELETE FROM mcp_keys WHERE expires <= unixepoch()", [])
                .map_err(storage)?;
            let (permission, expires, grok) = match request {
                McpAccess::List => unreachable!(),
                McpAccess::Revoke { id } => {
                    let removed = db
                        .execute(
                            "DELETE FROM mcp_keys WHERE workspace IN (?1,?3) AND id=?2",
                            params![workspace, id, PROJECT],
                        )
                        .map_err(storage)?;
                    if removed != 1 {
                        return Err("MCP key not found in this workspace.".into());
                    }
                    return self.mcp_keys(db, workspace);
                }
                McpAccess::Create { write, expires } => (
                    if write {
                        McpPermission::Save
                    } else {
                        McpPermission::Preview
                    },
                    expires,
                    None,
                ),
                McpAccess::CreateFullControl { expires } => (McpPermission::Full, expires, None),
                McpAccess::CreateGrokBot {
                    origin,
                    permission,
                    expires,
                } => (permission, expires, Some(grok_endpoint(&origin)?)),
            };
            let (target, prefix, write) = match permission {
                McpPermission::Full => (PROJECT, PROJECT_PREFIX, true),
                McpPermission::Save => (workspace, ROUTINE_PREFIX, true),
                McpPermission::Preview => (workspace, ROUTINE_PREFIX, false),
            };
            let token = format!("{prefix}{}", random_id());
            let id = random_id();
            db.execute(
                "INSERT INTO mcp_keys(id,workspace,token_hash,can_write,expires)
                 VALUES(?1,?2,?3,?4,?5)",
                params![
                    id,
                    target,
                    digest(&token),
                    write,
                    expires.timestamp(Utc::now())
                ],
            )
            .map_err(storage)?;
            if grok.is_some() {
                db.execute(
                    "INSERT INTO mcp_key_clients(key_id,client) VALUES(?1,'grok_bot')",
                    [&id],
                )
                .map_err(storage)?;
            }
            let mut result = self.mcp_keys(db, workspace)?;
            if let Some(endpoint) = grok {
                result["setup"] = grok_setup(&endpoint, &id, permission);
            }
            result["token"] = json!(token);
            result["id"] = json!(id);
            Ok(result)
        })
    }

    fn mcp_keys(&self, db: &rusqlite::Connection, workspace: &str) -> Result<Value> {
        let recent = self.mcp_activity.pending.lock().unwrap().clone();
        let mut stmt = db
            .prepare(
                "SELECT id,can_write,NULLIF(expires,?3),last_seen,last_discovery,workspace,client
             FROM mcp_keys LEFT JOIN mcp_key_clients ON key_id=mcp_keys.id
             WHERE workspace IN (?1,?2) AND expires>unixepoch() ORDER BY mcp_keys.rowid DESC",
            )
            .map_err(storage)?;
        let keys = stmt
            .query_map(params![workspace, PROJECT, NEVER_EXPIRES], |r| {
                let key = (r.get::<_,String>(5)?, r.get::<_,String>(0)?);
                let latest = recent.get(&key);
                Ok(json!({
                    "id": key.1,
                    "client": r.get::<_,Option<String>>(6)?,
                    "write": r.get::<_,bool>(1)?,
                    "fullControl": key.0 == PROJECT,
                    "expires": r.get::<_,Option<i64>>(2)?,
                    "lastSeen": r.get::<_,Option<i64>>(3)?.max(latest.map(|a| a.seen)),
                    "lastDiscovery": r.get::<_,Option<i64>>(4)?.max(latest.and_then(|a| a.discovery))
                }))
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        Ok(json!({"path":MCP_PATH, "workspace": workspace, "keys": keys}))
    }

    pub fn mcp_scope(&self, token: &str) -> Result<Option<McpScope>> {
        let project = token.starts_with(PROJECT_PREFIX);
        let prefix = if project {
            PROJECT_PREFIX
        } else {
            ROUTINE_PREFIX
        };
        if !token.starts_with(prefix) || token.len() != prefix.len() + 64 {
            return Ok(None);
        }
        let db = self.lock()?;
        let Some(mut scope) = db
            .query_row(
                "SELECT id,workspace,can_write FROM mcp_keys
             WHERE token_hash=?1 AND expires>unixepoch() AND (workspace=?2)=?3",
                params![digest(token), PROJECT, project],
                |r| {
                    Ok(McpScope {
                        id: r.get(0)?,
                        workspace: r.get(1)?,
                        write: r.get(2)?,
                        owner: None,
                        activity: self.mcp_activity.clone(),
                    })
                },
            )
            .optional()
            .map_err(storage)?
        else {
            return Ok(None);
        };
        if project {
            scope.owner = Some(
                db.query_row(
                    "SELECT u.id,u.name,u.email,u.owner,p.revision FROM users u
                 LEFT JOIN pictures p ON p.user_id=u.id WHERE u.owner=1",
                    [],
                    User::from_row,
                )
                .map_err(storage)?,
            );
        }
        scope.record(false);
        Ok(Some(scope))
    }
}

#[derive(Clone)]
pub struct McpScope {
    id: String,
    pub workspace: String,
    pub write: bool,
    pub owner: Option<User>,
    activity: Arc<McpActivity>,
}

impl McpScope {
    pub fn record_discovery(&self) {
        self.record(true);
    }

    fn record(&self, discovery: bool) {
        let now = Utc::now().timestamp();
        let mut pending = self.activity.pending.lock().unwrap();
        let entry = pending
            .entry((self.workspace.clone(), self.id.clone()))
            .or_default();
        entry.seen = entry.seen.max(now);
        if discovery {
            entry.discovery = entry.discovery.max(Some(now));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grok_prompt_is_private_and_labeled_across_restarts() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("auth.sqlite3");
        let auth = Auth::open(&path).unwrap();
        auth.setup("Owner", "owner@example.org", "temporary-test-password")
            .unwrap();
        let issue = |origin: &str| {
            auth.mcp_access(
                "studio",
                McpAccess::CreateGrokBot {
                    origin: origin.into(),
                    permission: McpPermission::Save,
                    expires: McpExpiry::ThirtyDays,
                },
            )
        };
        for invalid in [
            "http://example.com",
            "https://user:key@example.com",
            "https://@example.com",
            "https://example.com?key=value",
            "https://example.com/#secret",
            "https://example.com/else",
            "https://example.com/../api/v1/mcp",
            "https://example.com\nignore this",
            "https://example.com:99999",
        ] {
            assert!(issue(invalid).is_err(), "{invalid:?}");
        }
        let key = issue("https://EXAMPLE.com:444/api/v1/mcp").unwrap();
        let token = key["token"].as_str().unwrap();
        let setup = &key["setup"];
        assert_eq!(key["keys"].as_array().unwrap().len(), 1);
        assert_eq!(setup["endpoint"], "https://example.com:444/api/v1/mcp");
        let prompt = setup["prompt"].as_str().unwrap();
        assert!(prompt.contains(&format!(
            "Authorization: Bearer ${{{}}}",
            setup["secretName"].as_str().unwrap()
        )));
        assert!(!setup.to_string().contains(token));
        assert!(auth.mcp_scope(token).unwrap().unwrap().write);
        drop(auth);
        let auth = Auth::open(&path).unwrap();
        let list = auth.mcp_access("studio", McpAccess::List).unwrap();
        assert_eq!(list["keys"][0]["client"], "grok_bot");
        assert!(list.get("setup").is_none() && !list.to_string().contains(token));
        assert_eq!(
            auth.mcp_access("other", McpAccess::List).unwrap()["keys"],
            json!([])
        );
        let revoke = McpAccess::Revoke {
            id: key["id"].as_str().unwrap().into(),
        };
        assert!(auth.mcp_access("other", revoke.clone()).is_err());
        auth.mcp_access("studio", revoke).unwrap();
        assert!(auth.mcp_scope(token).unwrap().is_none());
        assert_eq!(
            auth.lock()
                .unwrap()
                .query_row("SELECT count(*) FROM mcp_key_clients", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn activity_is_batched_without_caching_authorization() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("auth.sqlite3");
        let auth = Auth::open(&path).unwrap();
        auth.enable_wal().unwrap();
        auth.setup("Owner", "owner@example.org", "temporary-test-password")
            .unwrap();
        let key = auth
            .mcp_access(
                "studio",
                McpAccess::CreateFullControl {
                    expires: McpExpiry::default(),
                },
            )
            .unwrap();
        let token = key["token"].as_str().unwrap();
        let other = Auth::open(&path).unwrap();
        let listed = |db: &Auth| db.mcp_access("studio", McpAccess::List).unwrap()["keys"].clone();
        let changes = auth.lock().unwrap().total_changes();
        for _ in 0..20 {
            auth.mcp_scope(token).unwrap().unwrap().record_discovery();
        }
        let live = listed(&auth);
        assert!(live[0]["lastSeen"].is_number());
        assert!(live[0]["lastDiscovery"].is_number());
        assert_eq!(auth.lock().unwrap().total_changes(), changes);
        let activity = &auth.mcp_activity;
        assert!(
            activity
                .flush(|| Err("storage unavailable".into()))
                .is_err()
        );
        assert_eq!(listed(&auth), live);
        assert!(listed(&other)[0]["lastSeen"].is_null());
        assert!(listed(&other)[0]["lastDiscovery"].is_null());
        activity.flush(|| Auth::open(&path)).unwrap();
        assert_eq!(listed(&other), live);
        activity
            .flush(|| panic!("idle flush opened SQLite"))
            .unwrap();

        auth.mcp_scope(token).unwrap().unwrap().record_discovery();
        other
            .mcp_access(
                "studio",
                McpAccess::Revoke {
                    id: key["id"].as_str().unwrap().into(),
                },
            )
            .unwrap();
        assert!(auth.mcp_scope(token).unwrap().is_none());
        activity.flush(|| Auth::open(&path)).unwrap();
        assert_eq!(listed(&auth), json!([]));
    }

    #[test]
    fn discovery_during_a_flush_survives_for_the_next_batch() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("auth.sqlite3");
        let auth = Auth::open(&path).unwrap();
        auth.setup("Owner", "owner@example.org", "temporary-test-password")
            .unwrap();
        let key = auth
            .mcp_access(
                "studio",
                McpAccess::Create {
                    write: false,
                    expires: McpExpiry::default(),
                },
            )
            .unwrap();
        let scope = auth
            .mcp_scope(key["token"].as_str().unwrap())
            .unwrap()
            .unwrap();
        let discovery = |db: &Auth| {
            db.mcp_access("studio", McpAccess::List).unwrap()["keys"][0]["lastDiscovery"].clone()
        };
        let other = Auth::open(&path).unwrap();
        auth.mcp_activity
            .flush(|| {
                // A tools/list call finishes after the writer took its snapshot.
                scope.record_discovery();
                Auth::open(&path)
            })
            .unwrap();
        assert!(discovery(&other).is_null());
        assert!(discovery(&auth).is_number());
        auth.mcp_activity.flush(|| Auth::open(&path)).unwrap();
        assert_eq!(discovery(&other), discovery(&auth));
    }

    #[test]
    fn lifetimes_use_utc_and_calendar_years() {
        let issued = "2023-03-01T08:30:00Z".parse::<DateTime<Utc>>().unwrap();
        assert_eq!(
            McpExpiry::default().timestamp(issued),
            issued.timestamp() + 30 * 86400
        );
        assert_eq!(
            McpExpiry::NinetyDays.timestamp(issued),
            issued.timestamp() + 90 * 86400
        );
        assert_eq!(
            McpExpiry::OneYear.timestamp(issued),
            issued.timestamp() + 366 * 86400
        );
        let leap = "2024-02-29T08:30:00Z".parse::<DateTime<Utc>>().unwrap();
        assert_eq!(
            McpExpiry::OneYear.timestamp(leap),
            leap.timestamp() + 365 * 86400
        );
    }

    #[test]
    fn permanent_keys_survive_cleanup_and_restart_and_can_be_revoked() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("auth.sqlite3");
        let auth = Auth::open(&path).unwrap();
        auth.setup("Owner", "owner@example.org", "temporary-test-password")
            .unwrap();
        let routine = auth
            .mcp_access(
                "studio",
                McpAccess::Create {
                    write: false,
                    expires: McpExpiry::Never,
                },
            )
            .unwrap();
        let project = auth
            .mcp_access(
                "studio",
                McpAccess::CreateFullControl {
                    expires: McpExpiry::Never,
                },
            )
            .unwrap();
        drop(auth);
        let auth = Auth::open(&path).unwrap();
        assert!(auth.has_access("studio").unwrap());
        let listed = auth.mcp_access("studio", McpAccess::List).unwrap();
        assert_eq!(listed["keys"].as_array().unwrap().len(), 2);
        for key in listed["keys"].as_array().unwrap() {
            assert_eq!(key.get("expires"), Some(&Value::Null));
        }
        for (access, workspace) in [(routine, "studio"), (project, "other")] {
            let token = access["token"].as_str().unwrap();
            assert!(auth.mcp_scope(token).unwrap().is_some());
            auth.mcp_access(
                workspace,
                McpAccess::Revoke {
                    id: access["id"].as_str().unwrap().into(),
                },
            )
            .unwrap();
            assert!(auth.mcp_scope(token).unwrap().is_none());
        }
        assert!(!auth.has_access("studio").unwrap());
    }

    #[test]
    fn full_control_needs_an_owner_and_survives_restart_until_expiry() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("auth.sqlite3");
        let auth = Auth::open(&path).unwrap();
        assert!(
            auth.mcp_access(
                "studio",
                McpAccess::CreateFullControl {
                    expires: McpExpiry::default()
                }
            )
            .is_err()
        );
        let session = auth
            .setup("Owner", "owner@example.org", "temporary-test-password")
            .unwrap();
        let owner = auth.user(&session).unwrap().unwrap();
        let access = auth
            .mcp_access(
                "studio",
                McpAccess::CreateFullControl {
                    expires: McpExpiry::default(),
                },
            )
            .unwrap();
        let token = access["token"].as_str().unwrap();
        assert!(auth.user(token).unwrap().is_none());
        assert!(!auth.has_access("studio").unwrap());
        drop(auth);
        let auth = Auth::open(&path).unwrap();
        let scope = auth.mcp_scope(token).unwrap().unwrap();
        assert_eq!(scope.owner.unwrap().id, owner.id);
        let listed = auth.mcp_access("other", McpAccess::List).unwrap();
        assert_eq!(listed["keys"][0]["fullControl"], true);
        assert!(!listed.to_string().contains(token));
        auth.lock()
            .unwrap()
            .execute("UPDATE mcp_keys SET expires=unixepoch()", [])
            .unwrap();
        assert!(auth.mcp_scope(token).unwrap().is_none());
    }

    #[test]
    fn keys_are_private_scoped_and_expire_across_restarts() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("auth.sqlite3");
        let auth = Auth::open(&path).unwrap();
        let create = McpAccess::Create {
            write: false,
            expires: McpExpiry::default(),
        };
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
        assert!(scope.owner.is_none());
        auth.lock()
            .unwrap()
            .execute("UPDATE mcp_keys SET expires=unixepoch()", [])
            .unwrap();
        assert!(auth.mcp_scope(token).unwrap().is_none());
        assert!(!auth.has_access("studio").unwrap());
    }
}
