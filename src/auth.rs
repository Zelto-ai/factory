//! Private identity store. The service authorizes the caller before it changes a
//! workspace. This module owns credentials, immutable ownership and token lifetimes.
mod mcp;
mod picture;
mod security;
mod totp;
mod webauthn;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
pub(crate) use mcp::McpActivity;
pub use mcp::{McpAccess, McpExpiry, McpPermission, McpScope};
use rand::{RngCore, rngs::OsRng};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
pub use security::{Password, SecurityRequest, needs_code};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Mutex, MutexGuard},
    time::Duration,
};
pub use totp::terminal_qr;
pub use webauthn::Assertion;

#[derive(Clone, Debug, Serialize)]
pub struct User {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    pub email: String,
    pub owner: bool,
    pub roles: HashMap<String, String>,
}

impl User {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            name: row.get(1)?,
            email: row.get(2)?,
            owner: row.get(3)?,
            picture: row.get(4)?,
            roles: HashMap::new(),
        })
    }
}

// The channel directory must not expose login addresses, invitations or roles.
#[derive(Clone, Serialize)]
pub(crate) struct ChannelMember {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    #[serde(skip)]
    pub role: String,
}

pub struct Auth {
    db: Mutex<Connection>,
    pub(crate) mcp_activity: std::sync::Arc<McpActivity>,
}

type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "Invalid email or password.";
const BAD_INVITE: &str =
    "Invalid invitation or credentials. Check the email address and expiration.";

fn storage(_: rusqlite::Error) -> String {
    "Authentication storage unavailable.".into()
}

fn normalized_email(email: &str) -> Result<String> {
    let email = email.trim().to_ascii_lowercase();
    let Some((local, domain)) = email.split_once('@') else {
        return Err("Enter a valid email address.".into());
    };
    if local.is_empty()
        || local.len() > 64
        || email.len() > 254
        || !local.bytes().all(|b| b.is_ascii_graphic() && b != b'@')
        || !domain.contains('.')
        || domain.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err("Enter a valid email address.".into());
    }
    Ok(email)
}

fn check_role(role: &str) -> Result<()> {
    match role {
        "admin" | "editor" | "viewer" => Ok(()),
        _ => Err("Choose admin, editor or viewer.".into()),
    }
}

fn credentials(name: &str, password: &str) -> Result<String> {
    if name.trim().is_empty()
        || name.trim().chars().count() > 100
        || name.chars().any(char::is_control)
    {
        return Err("Provide a name up to 100 characters.".into());
    }
    if !(12..=128).contains(&password.chars().count()) {
        return Err("Use a password of 12 to 128 characters.".into());
    }
    hash_password(password)
}

fn hash_password(password: &str) -> Result<String> {
    Argon2::default()
        .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
        .map(|hash| hash.to_string())
        .map_err(|_| "Unable to secure password.".into())
}

fn verify(password: &str, hash: &str) -> bool {
    password.len() <= 512
        && PasswordHash::new(hash).is_ok_and(|parsed| {
            Argon2::default()
                .verify_password(password.as_bytes(), &parsed)
                .is_ok()
        })
}

fn random_id() -> String {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn digest(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn session(db: &Connection, user: &str) -> Result<String> {
    let raw = random_id();
    db.execute("DELETE FROM sessions WHERE expires <= unixepoch()", [])
        .map_err(storage)?;
    db.execute(
        "INSERT INTO sessions(token_hash,user_id,expires) VALUES (?1,?2,unixepoch()+604800)",
        params![digest(&raw), user],
    )
    .map_err(storage)?;
    Ok(raw)
}

fn account(db: &Connection, email: &str) -> Result<Option<(String, String)>> {
    db.query_row(
        "SELECT id,password_hash FROM users WHERE email=?1",
        [email],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(storage)
}

impl Auth {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path).map_err(storage)?;
        #[cfg(unix)]
        if path != Path::new(":memory:") {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(path)
                .map_err(|_| "Cannot inspect authentication database.")?
                .permissions()
                .mode();
            if mode & 0o7777 != 0o600 {
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
                    .map_err(|_| "Cannot secure authentication database.")?;
            }
        }
        db.busy_timeout(Duration::from_secs(5)).map_err(storage)?;
        db.execute_batch("
            PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS users(
              id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
              password_hash TEXT NOT NULL, owner INTEGER NOT NULL CHECK(owner IN (0,1))
            );
            CREATE UNIQUE INDEX IF NOT EXISTS single_owner ON users(owner) WHERE owner=1;
            CREATE TABLE IF NOT EXISTS pictures(
              user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
              revision TEXT NOT NULL, png BLOB NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions(
              token_hash BLOB PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mcp_keys(
              id TEXT PRIMARY KEY, workspace TEXT NOT NULL, token_hash BLOB NOT NULL UNIQUE,
              can_write INTEGER NOT NULL CHECK(can_write IN (0,1)), expires INTEGER NOT NULL, last_seen INTEGER, last_discovery INTEGER
            );
            CREATE TABLE IF NOT EXISTS mcp_key_clients(
              key_id TEXT PRIMARY KEY REFERENCES mcp_keys(id) ON DELETE CASCADE, client TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS memberships(
              workspace TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
              role TEXT NOT NULL CHECK(role IN ('admin','editor','viewer')),
              PRIMARY KEY(workspace,user_id)
            );
            CREATE TABLE IF NOT EXISTS channel_subscriptions(
              workspace TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              board TEXT NOT NULL, PRIMARY KEY(workspace,user_id,board)
            );
            CREATE TRIGGER IF NOT EXISTS remove_channel_subscriptions
              AFTER DELETE ON memberships BEGIN
                DELETE FROM channel_subscriptions WHERE workspace=OLD.workspace AND user_id=OLD.user_id;
              END;
            CREATE TABLE IF NOT EXISTS invites(
              id TEXT PRIMARY KEY, workspace TEXT NOT NULL, email TEXT NOT NULL,
              role TEXT NOT NULL CHECK(role IN ('admin','editor','viewer')),
              token_hash BLOB NOT NULL UNIQUE, expires INTEGER NOT NULL,
              UNIQUE(workspace,email)
            );").map_err(storage)?;
        db.execute_batch(security::SCHEMA).map_err(storage)?;
        Ok(Self {
            db: Mutex::new(db),
            mcp_activity: Default::default(),
        })
    }

    /// Keep authorization reads independent of the background writer. Only
    /// the long-lived server connection needs to select this persistent mode.
    pub fn enable_wal(&self) -> Result<()> {
        self.lock()?
            .execute_batch("PRAGMA journal_mode=WAL;")
            .map_err(storage)
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>> {
        self.db
            .lock()
            .map_err(|_| "Authentication storage unavailable.".into())
    }

    // Serialize writes across processes. Keep expensive password work outside transactions.
    fn write<T>(&self, op: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut db = self.lock()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let result = op(&tx)?;
        tx.commit().map_err(storage)?;
        Ok(result)
    }

    pub fn initialized(&self) -> Result<bool> {
        self.lock()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM users WHERE owner=1)",
                [],
                |r| r.get(0),
            )
            .map_err(storage)
    }

    pub fn setup(&self, name: &str, email: &str, password: &str) -> Result<String> {
        let email = normalized_email(email)?;
        let hash = credentials(name, password)?;
        self.write(|db| {
            let id = random_id();
            let n = db
                .execute(
                    "INSERT INTO users(id,name,email,password_hash,owner)
                SELECT ?1,?2,?3,?4,1 WHERE NOT EXISTS(SELECT 1 FROM users)",
                    params![id, name.trim(), email, hash],
                )
                .map_err(storage)?;
            if n != 1 {
                return Err("An owner is already configured.".into());
            }
            session(db, &id)
        })
    }

    pub fn login(&self, email: &str, password: &str) -> Result<String> {
        self.login_with_code(email, password, "")
    }

    /// Accounts with an authenticator app also need a current or recovery code.
    pub fn login_with_code(&self, email: &str, password: &str, code: &str) -> Result<String> {
        let id = self.authenticate(email, password)?;
        // Commit the failed attempt too, so guesses count across restarts.
        self.write(|db| match security::second_factor(db, &id, code)? {
            Ok(()) => session(db, &id).map(Ok),
            Err(message) => Ok(Err(message.to_owned())),
        })?
    }

    pub(crate) fn authenticate(&self, email: &str, password: &str) -> Result<String> {
        let email = normalized_email(email).map_err(|_| INVALID)?;
        let found = account(&*self.lock()?, &email)?;
        let Some((id, hash)) = found else {
            // Spend the same password-hashing work for unknown accounts.
            if password.len() <= 512 {
                hash_password(password)?;
            }
            return Err(INVALID.into());
        };
        if !verify(password, &hash) {
            return Err(INVALID.into());
        }
        Ok(id)
    }

    pub fn user(&self, token: &str) -> Result<Option<User>> {
        let mut db = self.lock()?;
        let tx = db.transaction().map_err(storage)?;
        let Some(mut user) = tx
            .query_row(
                "SELECT u.id,u.name,u.email,u.owner,p.revision FROM users u LEFT JOIN pictures p ON p.user_id=u.id
            JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=?1 AND s.expires>unixepoch()",
                [digest(token)],
                User::from_row,
            )
            .optional()
            .map_err(storage)?
        else {
            return Ok(None);
        };
        user.roles = tx
            .prepare("SELECT workspace,role FROM memberships WHERE user_id=?1")
            .map_err(storage)?
            .query_map([&user.id], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(storage)?
            .collect::<rusqlite::Result<_>>()
            .map_err(storage)?;
        Ok(Some(user))
    }

    pub fn logout(&self, token: &str) -> Result<()> {
        self.lock()?
            .execute("DELETE FROM sessions WHERE token_hash=?1", [digest(token)])
            .map_err(storage)?;
        Ok(())
    }

    /// Prevent workspace ID reuse from inheriting old grants. Ownership is
    /// instance-wide, so members, active invites and MCP keys count.
    pub fn has_access(&self, workspace: &str) -> Result<bool> {
        self.lock()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM memberships WHERE workspace=?1)
             OR EXISTS(SELECT 1 FROM invites WHERE workspace=?1 AND expires>unixepoch())
             OR EXISTS(SELECT 1 FROM mcp_keys WHERE workspace=?1 AND expires>unixepoch())",
                [workspace],
                |r| r.get(0),
            )
            .map_err(storage)
    }

    pub(crate) fn channel_members(&self, workspace: &str) -> Result<Vec<ChannelMember>> {
        self.lock()?
            .prepare(
                "SELECT u.id,u.name,CASE WHEN u.owner THEN 'owner' ELSE m.role END,p.revision
             FROM users u LEFT JOIN pictures p ON p.user_id=u.id LEFT JOIN memberships m ON m.user_id=u.id AND m.workspace=?1
             WHERE u.owner OR m.role IS NOT NULL ORDER BY u.owner DESC,u.name,u.id",
            )
            .map_err(storage)?
            .query_map([workspace], |r| {
                Ok(ChannelMember {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    role: r.get(2)?,
                    picture: r.get(3)?,
                })
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<_>>()
            .map_err(storage)
    }

    pub fn members(&self, workspace: &str) -> Result<Value> {
        let mut db = self.lock()?;
        let tx = db.transaction().map_err(storage)?;
        let members = tx
            .prepare(
                "SELECT u.id,u.name,u.email,CASE WHEN u.owner THEN 'owner' ELSE m.role END,p.revision
             FROM users u LEFT JOIN pictures p ON p.user_id=u.id LEFT JOIN memberships m ON m.user_id=u.id AND m.workspace=?1
             WHERE u.owner OR m.role IS NOT NULL ORDER BY u.owner DESC,u.email",
            )
            .map_err(storage)?
            .query_map([workspace], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "name": r.get::<_, String>(1)?,
                    "email": r.get::<_, String>(2)?,
                    "role": r.get::<_, String>(3)?,
                    "picture": r.get::<_,Option<String>>(4)?,
                }))
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        let invites = tx
            .prepare(
                "SELECT id,email,role,expires FROM invites
             WHERE workspace=?1 AND expires>unixepoch() ORDER BY email",
            )
            .map_err(storage)?
            .query_map([workspace], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "email": r.get::<_, String>(1)?,
                    "role": r.get::<_, String>(2)?,
                    "expires": r.get::<_, i64>(3)?,
                }))
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        let subscriptions = tx
            .prepare(
                "SELECT board,user_id FROM channel_subscriptions
                 WHERE workspace=?1 ORDER BY board,user_id",
            )
            .map_err(storage)?
            .query_map([workspace], |r| {
                Ok(json!({"board":r.get::<_,String>(0)?, "user":r.get::<_,String>(1)?}))
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        Ok(json!({"members":members,"invites":invites,"subscriptions":subscriptions}))
    }

    // The session may predate a role change. Always resolve the actor and the
    // target against current memberships in the same transaction as the operation.
    fn subscriber(
        db: &Connection,
        workspace: &str,
        actor: Option<&str>,
        target: Option<&str>,
        manage: bool,
    ) -> Result<String> {
        const FORBIDDEN: &str = "Forbidden: insufficient workspace permissions.";
        const SETUP: &str = "Set up a Factory owner account to use private channel subscriptions.";
        let role = |id: &str| -> Result<String> {
            db.query_row(
                "SELECT CASE WHEN u.owner THEN 'owner' ELSE m.role END FROM users u
                 LEFT JOIN memberships m ON m.workspace=?1 AND m.user_id=u.id
                 WHERE u.id=?2 AND (u.owner OR m.role IS NOT NULL)",
                params![workspace, id],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(|| FORBIDDEN.into())
        };
        let Some(actor) = actor else {
            // Trusted local CLI / MCP only. Default to the installation owner.
            if let Some(target) = target {
                role(target)?;
                return Ok(target.into());
            }
            return db
                .query_row("SELECT id FROM users WHERE owner=1", [], |r| r.get(0))
                .optional()
                .map_err(storage)?
                .ok_or_else(|| SETUP.into());
        };
        if actor == "local" {
            return Err(SETUP.into());
        }
        let current = role(actor)?;
        let target = target.unwrap_or(actor);
        if target != actor {
            if !manage || !matches!(current.as_str(), "owner" | "admin") {
                return Err(FORBIDDEN.into());
            }
            role(target)?;
        }
        Ok(target.into())
    }

    pub(crate) fn review_subscriptions(
        &self,
        workspace: &str,
        actor: Option<&str>,
        target: Option<&str>,
    ) -> Result<(String, Vec<String>)> {
        let mut db = self.lock()?;
        let tx = db.transaction().map_err(storage)?;
        let user = Self::subscriber(&tx, workspace, actor, target, false)?;
        let boards = tx
            .prepare(
                "SELECT board FROM channel_subscriptions
                 WHERE workspace=?1 AND user_id=?2 ORDER BY board",
            )
            .map_err(storage)?
            .query_map(params![workspace, user], |r| r.get(0))
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        Ok((user, boards))
    }

    pub(crate) fn set_subscription(
        &self,
        workspace: &str,
        board: Option<&str>,
        actor: Option<&str>,
        target: Option<&str>,
        subscribe: bool,
    ) -> Result<String> {
        self.write(|db| {
            let user = Self::subscriber(db, workspace, actor, target, true)?;
            let board = board.ok_or("Channel not found in this workspace.")?;
            let sql = if subscribe {
                "INSERT INTO channel_subscriptions(workspace,user_id,board) VALUES(?1,?2,?3)
                 ON CONFLICT(workspace,user_id,board) DO NOTHING"
            } else {
                "DELETE FROM channel_subscriptions WHERE workspace=?1 AND user_id=?2 AND board=?3"
            };
            db.execute(sql, params![workspace, user, board])
                .map_err(storage)?;
            Ok(user)
        })
    }

    pub(crate) fn remove_subscriptions(&self, removed: &[(&str, &str)]) -> Result<()> {
        self.write(|db| {
            let mut stmt = db
                .prepare("DELETE FROM channel_subscriptions WHERE workspace=?1 AND board=?2")
                .map_err(storage)?;
            for pair in removed {
                stmt.execute(*pair).map_err(storage)?;
            }
            Ok(())
        })
    }

    pub fn invite(&self, workspace: &str, email: &str, role: &str) -> Result<String> {
        check_role(role)?;
        if !self.initialized()? {
            return Err("Set up the owner before inviting members.".into());
        }
        let email = normalized_email(email)?;
        self.write(|db| {
            let exists: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM users u
                LEFT JOIN memberships m ON m.user_id=u.id AND m.workspace=?1
                WHERE u.email=?2 AND (u.owner OR m.role IS NOT NULL))",
                    params![workspace, email],
                    |r| r.get(0),
                )
                .map_err(storage)?;
            if exists {
                return Err("This account already belongs to the workspace.".into());
            }
            let token = random_id();
            db.execute(
                "INSERT INTO invites(id,workspace,email,role,token_hash,expires)
                VALUES(?1,?2,?3,?4,?5,unixepoch()+172800)
                ON CONFLICT(workspace,email) DO UPDATE SET id=excluded.id,role=excluded.role,
                    token_hash=excluded.token_hash,expires=excluded.expires",
                params![random_id(), workspace, email, role, digest(&token)],
            )
            .map_err(storage)?;
            Ok(token)
        })
    }

    pub fn accept(&self, token: &str, name: &str, email: &str, password: &str) -> Result<String> {
        self.accept_with_code(token, name, email, password, "")
    }

    pub fn accept_with_code(
        &self,
        token: &str,
        name: &str,
        email: &str,
        password: &str,
        code: &str,
    ) -> Result<String> {
        let email = normalized_email(email).map_err(|_| BAD_INVITE)?;
        let key = digest(token);
        let previous = {
            let db = self.lock()?;
            let valid: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM invites
                 WHERE token_hash=?1 AND email=?2 AND expires>unixepoch())",
                    params![key, email],
                    |r| r.get(0),
                )
                .map_err(storage)?;
            if !valid {
                return Err(BAD_INVITE.into());
            }
            account(&db, &email)?
        };
        let new_hash = match &previous {
            Some((_, hash)) if verify(password, hash) => None,
            Some(_) => return Err(BAD_INVITE.into()),
            None => Some(credentials(name, password)?),
        };
        self.write(|db| {
            // An existing account signs in here, so its second factor applies.
            // Check it before the invitation is consumed.
            if let Some((id, _)) = &previous
                && let Err(message) = security::second_factor(db, id, code)?
            {
                return Ok(Err(message.to_owned()));
            }
            // Validate and consume together. A revoke, rotation or concurrent accept
            // during password verification must invalidate this attempt.
            let grant = db
                .query_row(
                    "DELETE FROM invites WHERE token_hash=?1 AND email=?2
                AND expires>unixepoch() RETURNING workspace,role",
                    params![key, email],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()
                .map_err(storage)?;
            let (workspace, role) = grant.ok_or(BAD_INVITE)?;
            if account(db, &email)? != previous {
                return Err(BAD_INVITE.into());
            }
            let id = if let Some((id, _)) = previous {
                id
            } else {
                let id = random_id();
                db.execute(
                    "INSERT INTO users(id,name,email,password_hash,owner) VALUES(?1,?2,?3,?4,0)",
                    params![id, name.trim(), email, new_hash],
                )
                .map_err(storage)?;
                id
            };
            db.execute(
                "INSERT INTO memberships(workspace,user_id,role) VALUES(?1,?2,?3)",
                params![workspace, id, role],
            )
            .map_err(storage)?;
            session(db, &id).map(Ok)
        })?
    }

    pub fn revoke(&self, workspace: &str, id: &str) -> Result<()> {
        let count = self
            .lock()?
            .execute(
                "DELETE FROM invites WHERE workspace=?1 AND id=?2",
                params![workspace, id],
            )
            .map_err(storage)?;
        if count == 1 {
            Ok(())
        } else {
            Err("Invitation not found.".into())
        }
    }

    pub fn set_role(&self, workspace: &str, id: &str, role: &str) -> Result<()> {
        check_role(role)?;
        let count = self
            .lock()?
            .execute(
                "UPDATE memberships SET role=?3 WHERE workspace=?1 AND user_id=?2",
                params![workspace, id, role],
            )
            .map_err(storage)?;
        if count == 1 {
            Ok(())
        } else {
            Err("Workspace member not found.".into())
        }
    }

    pub fn remove(&self, workspace: &str, id: &str) -> Result<()> {
        let count = self
            .lock()?
            .execute(
                "DELETE FROM memberships WHERE workspace=?1 AND user_id=?2",
                params![workspace, id],
            )
            .map_err(storage)?;
        if count == 1 {
            Ok(())
        } else {
            Err("Workspace member not found.".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::Barrier, thread};
    use tempfile::tempdir;

    const PASSWORD: &str = "a synthetic test password";
    const OWNER: &str = "owner@example.org";
    const MEMBER: &str = "member@example.org";

    fn initialized() -> Auth {
        let auth = Auth::open(Path::new(":memory:")).unwrap();
        auth.setup("Operator", OWNER, PASSWORD).unwrap();
        auth
    }

    #[test]
    fn credentials_and_expiring_sessions_survive_restart_without_plaintext() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("auth.sqlite3");
        let auth = Auth::open(&path).unwrap();
        assert!(!auth.initialized().unwrap());
        assert!(auth.invite("studio", MEMBER, "editor").is_err());
        for (name, email, password) in [
            (" ", OWNER, PASSWORD),
            ("Operator", "bad@@example.org", PASSWORD),
            ("Operator", OWNER, "12345678901"),
            ("Operator", OWNER, &"x".repeat(129)),
        ] {
            assert!(auth.setup(name, email, password).is_err());
        }
        let raw = auth
            .setup("  Operator ", " OWNER@Example.org ", PASSWORD)
            .unwrap();
        drop(auth);
        let auth = Auth::open(&path).unwrap();
        assert!(auth.initialized().unwrap());
        let owner = auth.user(&raw).unwrap().unwrap();
        assert!(owner.owner);
        assert_eq!(owner.email, OWNER);
        assert_eq!(owner.name, "Operator");
        {
            let db = auth.lock().unwrap();
            let (_, hash) = account(&db, OWNER).unwrap().unwrap();
            assert!(hash.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"));
            let (stored, remaining) = db
                .query_row(
                    "SELECT token_hash,expires-unixepoch() FROM sessions",
                    [],
                    |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, i64>(1)?)),
                )
                .unwrap();
            assert_eq!(stored, digest(&raw));
            assert!((604790..=604800).contains(&remaining));
        }
        assert_eq!(auth.login(OWNER, "wrong password").unwrap_err(), INVALID);
        assert_eq!(auth.login(MEMBER, PASSWORD).unwrap_err(), INVALID);
        let second = auth.login("OWNER@example.org", PASSWORD).unwrap();
        auth.logout(&raw).unwrap();
        assert!(auth.user(&raw).unwrap().is_none());
        assert_eq!(auth.user(&second).unwrap().unwrap().id, owner.id);
        auth.lock()
            .unwrap()
            .execute("UPDATE sessions SET expires=unixepoch()", [])
            .unwrap();
        assert!(auth.user(&second).unwrap().is_none());
    }

    #[test]
    fn invitations_are_scoped_rotated_revocable_and_expire() {
        let auth = initialized();
        assert!(!auth.has_access("studio").unwrap());
        assert!(auth.invite("studio", OWNER, "admin").is_err());
        assert!(auth.invite("studio", MEMBER, "owner").is_err());
        let old = auth.invite("studio", MEMBER, "admin").unwrap();
        let fresh = auth
            .invite("studio", "Member@example.ORG", "viewer")
            .unwrap();
        assert!(auth.has_access("studio").unwrap());
        assert!(!auth.has_access("sandbox").unwrap());
        let list = auth.members("studio").unwrap();
        assert_eq!(list["members"][0]["role"], "owner");
        assert_eq!(list["invites"].as_array().unwrap().len(), 1);
        assert_eq!(list["invites"][0]["role"], "viewer");
        assert_eq!(list["invites"][0]["email"], MEMBER);
        assert!(!list.to_string().contains(&fresh));
        let id = list["invites"][0]["id"].as_str().unwrap();
        assert!(auth.accept(&old, "Alex", MEMBER, PASSWORD).is_err());
        assert!(
            auth.accept(&fresh, "Alex", "other@example.org", PASSWORD)
                .is_err()
        );
        assert!(auth.revoke("sandbox", id).is_err());
        auth.revoke("studio", id).unwrap();
        assert!(auth.accept(&fresh, "Alex", MEMBER, PASSWORD).is_err());
        let expire = auth.invite("studio", MEMBER, "editor").unwrap();
        {
            let db = auth.lock().unwrap();
            let (hash, remaining) = db
                .query_row(
                    "SELECT token_hash,expires-unixepoch() FROM invites",
                    [],
                    |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, i64>(1)?)),
                )
                .unwrap();
            assert_eq!(hash, digest(&expire));
            assert!((172790..=172800).contains(&remaining));
            db.execute("UPDATE invites SET expires=unixepoch()", [])
                .unwrap();
        }
        assert!(auth.accept(&expire, "Alex", MEMBER, PASSWORD).is_err());
        assert_eq!(auth.members("studio").unwrap()["invites"], json!([]));
        assert!(!auth.has_access("studio").unwrap());
    }

    #[test]
    fn existing_account_must_authenticate_and_live_sessions_follow_grants() {
        let auth = initialized();
        let first = auth.invite("studio", MEMBER, "editor").unwrap();
        let session = auth.accept(&first, "Alex", MEMBER, PASSWORD).unwrap();
        let user = auth.user(&session).unwrap().unwrap();
        assert!(!user.owner);
        assert_eq!(user.roles["studio"], "editor");
        assert!(auth.invite("studio", MEMBER, "viewer").is_err());
        assert!(auth.set_role("studio", &user.id, "owner").is_err());
        assert!(auth.set_role("sandbox", &user.id, "admin").is_err());
        let second = auth.invite("sandbox", MEMBER, "admin").unwrap();
        assert!(
            auth.accept(&second, "Mallory", MEMBER, "bad password")
                .is_err()
        );
        let another = auth.accept(&second, "", MEMBER, PASSWORD).unwrap();
        let accepted = auth.user(&another).unwrap().unwrap();
        assert_eq!(accepted.id, user.id);
        assert_eq!(accepted.name, "Alex");
        auth.set_role("studio", &user.id, "viewer").unwrap();
        assert_eq!(
            auth.user(&session).unwrap().unwrap().roles["studio"],
            "viewer"
        );
        auth.remove("studio", &user.id).unwrap();
        let remaining = auth.user(&session).unwrap().unwrap();
        assert_eq!(remaining.roles.len(), 1);
        assert_eq!(remaining.roles["sandbox"], "admin");
        assert!(!auth.has_access("studio").unwrap());
        assert!(auth.has_access("sandbox").unwrap());
        let owner = auth.members("studio").unwrap()["members"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(auth.remove("studio", &owner).is_err());
        assert!(auth.set_role("sandbox", &owner, "editor").is_err());
    }

    #[test]
    fn two_connections_cannot_bootstrap_twice_or_replay_a_grant() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("auth.sqlite3");
        let a = Auth::open(&path).unwrap();
        let b = Auth::open(&path).unwrap();
        let barrier = Barrier::new(2);
        thread::scope(|s| {
            let attempt = s.spawn(|| {
                barrier.wait();
                a.setup("First", OWNER, PASSWORD)
            });
            barrier.wait();
            let other = b.setup("Second", "second@example.org", PASSWORD);
            assert_ne!(attempt.join().unwrap().is_ok(), other.is_ok());
        });
        let token = a.invite("studio", MEMBER, "editor").unwrap();
        thread::scope(|s| {
            let attempt = s.spawn(|| {
                barrier.wait();
                a.accept(&token, "Alex", MEMBER, PASSWORD)
            });
            barrier.wait();
            let other = b.accept(&token, "Alex", MEMBER, PASSWORD);
            assert_ne!(attempt.join().unwrap().is_ok(), other.is_ok());
        });
        assert!(a.accept(&token, "Alex", MEMBER, PASSWORD).is_err());
        let list = b.members("studio").unwrap();
        assert_eq!(list["members"].as_array().unwrap().len(), 2);
        assert_eq!(list["invites"], json!([]));
    }
}
