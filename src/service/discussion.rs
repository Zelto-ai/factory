//! Workspace channel history is local to the host, separate from the work queue.
//! Posting or linking a task never submits work or contacts a managed sync.
use super::{Action, Service, access::FORBIDDEN};
use crate::auth::{ChannelMember, User};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, Deserialize, JsonSchema, clap::Subcommand)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    /// Post to a channel or reply to a root message. Supply a stable key on retries.
    Post {
        board: String,
        #[serde(default)]
        #[arg(default_value = "")]
        text: String,
        /// Inline PNG, JPEG or WebP data URL. The CLI also accepts a local file.
        #[arg(long, value_parser = upload)]
        image: Option<String>,
        #[arg(long)]
        thread: Option<i64>,
        #[arg(long)]
        task: Option<String>,
        #[arg(long)]
        key: Option<String>,
    },
    /// Edit your message using the version from messages.
    Edit {
        board: String,
        id: i64,
        text: String,
        #[arg(long)]
        version: i64,
    },
    /// Remove your message. Admins can moderate other people's messages.
    Delete {
        board: String,
        id: i64,
        #[arg(long)]
        version: i64,
    },
    /// Add or remove your reaction.
    React {
        board: String,
        id: i64,
        emoji: String,
        #[arg(long, action = clap::ArgAction::Set, required = true)]
        active: bool,
    },
    /// Follow or unfollow a root message.
    Follow {
        board: String,
        id: i64,
        #[arg(long, action = clap::ArgAction::Set, required = true)]
        active: bool,
    },
    /// Pin or unpin a message in this channel.
    Pin {
        board: String,
        id: i64,
        #[arg(long, action = clap::ArgAction::Set, required = true)]
        active: bool,
    },
    /// Add or remove a shared message label.
    Label {
        board: String,
        id: i64,
        label: String,
        #[arg(long, action = clap::ArgAction::Set, required = true)]
        active: bool,
    },
    /// Mark the channel read up to a message ID from this channel.
    Read {
        board: String,
        #[arg(long)]
        through: i64,
    },
}

impl Request {
    fn board(&self) -> &str {
        match self {
            Self::Post { board, .. }
            | Self::Edit { board, .. }
            | Self::Delete { board, .. }
            | Self::React { board, .. }
            | Self::Follow { board, .. }
            | Self::Pin { board, .. }
            | Self::Label { board, .. }
            | Self::Read { board, .. } => board,
        }
    }
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS channels (
    id INTEGER PRIMARY KEY,
    workspace TEXT NOT NULL,
    board TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS active_channel ON channels(workspace,board) WHERE archived=0;
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel INTEGER NOT NULL REFERENCES channels(id),
    thread INTEGER REFERENCES messages(id),
    author TEXT NOT NULL,
    name TEXT NOT NULL,
    body TEXT NOT NULL,
    searchable TEXT NOT NULL,
    task TEXT,
    created INTEGER NOT NULL DEFAULT (unixepoch()),
    edited INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    deleted INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    request_key BLOB,
    fingerprint BLOB,
    UNIQUE(channel, author, request_key)
);
CREATE INDEX IF NOT EXISTS history ON messages(channel,id);
CREATE INDEX IF NOT EXISTS replies ON messages(channel,thread,id);
CREATE TABLE IF NOT EXISTS attachments (
    message INTEGER PRIMARY KEY REFERENCES messages(id),
    image TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reactions (
    message INTEGER NOT NULL REFERENCES messages(id),
    emoji TEXT NOT NULL,
    actor TEXT NOT NULL,
    PRIMARY KEY(message,emoji,actor)
);
CREATE TABLE IF NOT EXISTS labels (
    message INTEGER NOT NULL REFERENCES messages(id),
    label TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY(message,label)
);
CREATE TABLE IF NOT EXISTS follows (
    message INTEGER NOT NULL REFERENCES messages(id),
    actor TEXT NOT NULL,
    PRIMARY KEY(message,actor)
);
CREATE TABLE IF NOT EXISTS reads (
    channel INTEGER NOT NULL REFERENCES channels(id),
    actor TEXT NOT NULL,
    through INTEGER NOT NULL,
    PRIMARY KEY(channel,actor)
);";

type Result<T> = std::result::Result<T, String>;
fn storage(_: rusqlite::Error) -> String {
    "Channel history unavailable. Check the Factory host storage.".into()
}
const UNKNOWN: &str = "Message not found in this channel.";

impl Service {
    // A board ID can be reused after deletion. Archive the old conversation
    // when reintroducing that ID, while the board is still absent from the
    // saved config. A failed config write cannot hide an active discussion.
    pub(super) fn archive_reused_channels(
        &self,
        base: &super::Config,
        next: &super::Config,
    ) -> Result<()> {
        let path = self.directory.join("discussion.sqlite3");
        if !path.try_exists().map_err(super::err)? {
            return Ok(());
        }
        let old: std::collections::HashSet<_> = base
            .workspaces
            .iter()
            .flat_map(|ws| ws.boards.iter().map(|b| (&ws.id, &b.id)))
            .collect();
        let mut added = next
            .workspaces
            .iter()
            .flat_map(|ws| ws.boards.iter().map(|b| (&ws.id, &b.id)))
            .filter(|pair| !old.contains(pair))
            .peekable();
        if added.peek().is_none() {
            return Ok(());
        }
        let mut db = Connection::open(path).map_err(storage)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        for (ws, board) in added {
            tx.execute(
                "UPDATE channels SET archived=1 WHERE workspace=?1 AND board=?2 AND archived=0",
                params![ws, board],
            )
            .map_err(storage)?;
        }
        tx.commit().map_err(storage)
    }

    pub(super) fn discussion(&self, actor: Option<&User>, action: Action) -> Result<Value> {
        let (workspace, board) = match &action {
            Action::Discussion { workspace, request } => (workspace, request.board()),
            Action::Messages {
                workspace, board, ..
            } => (workspace, board.as_str()),
            _ => return Err(FORBIDDEN.into()),
        };
        let _lock = self.edit_lock()?;
        let (user, members) = self.discussion_actor(actor, workspace)?;
        let config = self.config()?;
        let ws = config.workspace(workspace)?;
        ws.board(board)?;
        if let Action::Discussion { request, .. } = &action {
            if user.role == "viewer" && !matches!(**request, Request::Read { .. }) {
                return Err(FORBIDDEN.into());
            }
            if let Request::Post { task: Some(id), .. } = request.as_ref()
                && !self
                    .runtime
                    .task(workspace, id)
                    .is_ok_and(|task| task.board == board)
            {
                return Err("Choose a task from this channel.".into());
            }
        }
        let write = matches!(action, Action::Discussion { .. });
        let path = self.directory.join("discussion.sqlite3");
        let exists = path.try_exists().map_err(super::err)?;
        let mut db = if write {
            Connection::open(&path)
        } else if exists {
            Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        } else {
            Connection::open_in_memory()
        }
        .map_err(storage)?;
        // Failed initial posts must leave a readable (empty) history.
        if !exists || write {
            db.execute_batch(SCHEMA).map_err(storage)?;
        } else if !db.table_exists(None, "attachments").map_err(storage)? {
            // Read pre-attachment databases without migrating on a read-only request.
            db.execute_batch(
                "CREATE TEMP VIEW attachments AS SELECT NULL AS message, NULL AS image WHERE 0",
            )
            .map_err(storage)?;
        }
        let tx = db
            .transaction_with_behavior(if write {
                TransactionBehavior::Immediate
            } else {
                TransactionBehavior::Deferred
            })
            .map_err(storage)?;
        if write {
            tx.execute(
                "INSERT OR IGNORE INTO channels(workspace,board) VALUES(?1,?2)",
                params![workspace, board],
            )
            .map_err(storage)?;
        }
        let channel: i64 = tx
            .query_row(
                "SELECT id FROM channels WHERE workspace=?1 AND board=?2 AND archived=0",
                params![workspace, board],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage)?
            .unwrap_or_default();
        let read = tx
            .query_row(
                "SELECT through FROM reads WHERE channel=?1 AND actor=?2",
                params![channel, user.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage)?
            .unwrap_or_default();
        let mut view = View {
            db: &tx,
            channel,
            user: &user,
            pictures: members
                .iter()
                .filter_map(|m| m.picture.as_deref().map(|rev| (m.id.as_str(), rev)))
                .collect(),
            read,
        };
        let result = match &action {
            Action::Messages { .. } => view.page(ws, &action)?,
            Action::Discussion { request, .. } => {
                let message = view.apply(request)?;
                json!({"workspace":workspace,"board":board,"message":message,"read":view.read})
            }
            _ => unreachable!(),
        };
        tx.commit().map_err(storage)?;
        Ok(result)
    }
}

// A channel identifier here is the private database key resolved from the
// verified (workspace, board) pair. No caller can supply this value.
struct View<'a> {
    db: &'a Connection,
    channel: i64,
    user: &'a ChannelMember,
    pictures: std::collections::HashMap<&'a str, &'a str>,
    read: i64,
}

const IMAGE_LIMIT: usize = 512 * 1024;
const PAGE_MEDIA_LIMIT: usize = 2 * 1024 * 1024;

// This parser runs only for an explicit CLI argument. Deserialization from
// API, MCP and stdin never treats a user-supplied string as a filesystem path.
fn upload(input: &str) -> Result<String> {
    use std::io::Read;
    if input.starts_with("data:") {
        return Ok(input.to_owned());
    }
    let mut bytes = vec![];
    std::fs::File::open(input)
        .map_err(super::err)?
        .take(IMAGE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(super::err)?;
    let (mime, _, _) = crate::model::image::inspect(&bytes)?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn check_image(image: &str) -> Result<()> {
    let (header, data) = image
        .split_once(',')
        .ok_or("Use an inline image data URL.")?;
    if data.len() > IMAGE_LIMIT.div_ceil(3) * 4 {
        return Err("Image exceeds 512 KiB.".into());
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| "Invalid image encoding.")?;
    let (mime, _, _) = crate::model::image::inspect(&bytes)?;
    if header != format!("data:{mime};base64") {
        return Err("Image content and media type must match.".into());
    }
    Ok(())
}

fn check_text(text: &str, has_image: bool) -> Result<()> {
    if (!has_image && text.trim().is_empty()) || text.len() > 16 * 1024 || text.contains('\0') {
        return Err("Provide text up to 16 KiB or attach an image.".into());
    }
    Ok(())
}

fn check_tag(tag: &str, max: usize) -> Result<()> {
    if tag.is_empty() || tag.trim() != tag || tag.len() > max || tag.chars().any(char::is_control) {
        return Err(format!(
            "Use a nonempty value up to {max} bytes without surrounding whitespace or control characters."
        ));
    }
    Ok(())
}

impl View<'_> {
    fn message(&self, id: i64) -> Result<Value> {
        let mut item = self.db.prepare_cached(
            "SELECT m.thread,m.author,m.name,m.body,m.task,m.version,m.created,m.edited,
                    m.deleted,m.pinned,
                    EXISTS(SELECT 1 FROM follows WHERE message=coalesce(m.thread,m.id) AND actor=?3),
                    a.image
             FROM messages m LEFT JOIN attachments a ON a.message=m.id
             WHERE m.channel=?1 AND m.id=?2"
        ).map_err(storage)?;
        let mut message = item
            .query_row(params![self.channel, id, self.user.id], |r| {
                let mut result = json!({
                    "id": id,
                    "thread": r.get::<_,Option<i64>>(0)?,
                    "author": r.get::<_,String>(1)?,
                    "name": r.get::<_,String>(2)?,
                    "text": r.get::<_,String>(3)?,
                    "task": r.get::<_,Option<String>>(4)?,
                    "version": r.get::<_,i64>(5)?,
                    "created": r.get::<_,i64>(6)?,
                    "edited": r.get::<_,Option<i64>>(7)?,
                    "deleted": r.get::<_,bool>(8)?,
                    "pinned": r.get::<_,bool>(9)?,
                    "following": r.get::<_,bool>(10)?,
                });
                if result["deleted"] == false {
                    let refs = crate::runtime::artifacts::detect(
                        result["text"].as_str().unwrap_or_default(),
                    );
                    if !refs.is_empty() {
                        result["artifacts"] = json!(refs);
                    }
                }
                if let Some(image) = r.get::<_, Option<String>>(11)? {
                    result["image"] = Value::String(image);
                }
                Ok(result)
            })
            .optional()
            .map_err(storage)?
            .ok_or(UNKNOWN)?;
        if let Some(revision) = message["author"]
            .as_str()
            .and_then(|id| self.pictures.get(id))
        {
            message["picture"] = json!(revision);
        }
        // Auxiliary rows reference a globally unique message id. Only query
        // them after checking the requested id against this channel.
        let mut reactions = self
            .db
            .prepare_cached(
                "SELECT emoji,count(*),max(actor=?2) FROM reactions
             WHERE message=?1 GROUP BY emoji ORDER BY emoji",
            )
            .map_err(storage)?;
        let votes = reactions
            .query_map(params![id, self.user.id], |r| {
                Ok(json!({
                    "emoji": r.get::<_,String>(0)?,
                    "count": r.get::<_,i64>(1)?,
                    "mine": r.get::<_,bool>(2)?
                }))
            })
            .map_err(storage)?;
        message["reactions"] =
            Value::Array(votes.collect::<rusqlite::Result<_>>().map_err(storage)?);
        let mut labels = self
            .db
            .prepare_cached("SELECT label FROM labels WHERE message=?1 ORDER BY label")
            .map_err(storage)?;
        message["labels"] = json!(
            labels
                .query_map([id], |r| r.get::<_, String>(0))
                .map_err(storage)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(storage)?
        );
        let (replies, unread): (i64, i64) = self
            .db
            .query_row(
                "SELECT count(*), count(*) FILTER (WHERE id>?3 AND author<>?4)
             FROM messages WHERE channel=?1 AND thread=?2 AND deleted=0",
                params![self.channel, id, self.read, self.user.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(storage)?;
        message["replies"] = json!(replies);
        message["unread"] = json!(unread);
        Ok(message)
    }

    fn page(&self, ws: &crate::model::Workspace, action: &Action) -> Result<Value> {
        let Action::Messages {
            board,
            thread,
            before,
            limit,
            search,
            pinned,
            following,
            label,
            ..
        } = action
        else {
            unreachable!()
        };
        let limit = limit.unwrap_or(50);
        if !(1..=100).contains(&limit) || before.is_some_and(|n| n <= 0) {
            return Err("Use a limit of 1–100 and a positive before cursor.".into());
        }
        let search = search.as_deref().unwrap_or_default().trim().to_lowercase();
        if search.len() > 512 || search.contains('\0') {
            return Err("Use a search term up to 512 bytes.".into());
        }
        if let Some(tag) = label {
            check_tag(tag, 64)?;
        }
        let root = thread.map(|id| self.message(id)).transpose()?;
        if root.as_ref().is_some_and(|m| !m["thread"].is_null()) {
            return Err("Choose the root message to view this thread.".into());
        }
        // Browsing shows top-level threads. Search, label and pin results also
        // include matching replies, each carrying its root id for navigation.
        let pinned = pinned.unwrap_or(false);
        let following = following.unwrap_or(false);
        let include_replies = pinned || label.is_some() || !search.is_empty();
        let mut stmt=self.db.prepare(
            "SELECT m.id FROM messages m WHERE m.channel=?1 AND m.id<?2
             AND ((?3 IS NULL AND (?4 OR m.thread IS NULL)) OR m.thread=?3)
             AND (m.deleted=0 OR (m.thread IS NULL AND EXISTS(
                SELECT 1 FROM messages r WHERE r.channel=m.channel AND r.thread=m.id AND r.deleted=0)))
             AND (?5='' OR instr(m.searchable,?5)>0)
             AND (NOT ?6 OR m.pinned=1)
             AND (NOT ?7 OR EXISTS(SELECT 1 FROM follows f WHERE f.message=coalesce(m.thread,m.id) AND f.actor=?8))
             AND (?9 IS NULL OR EXISTS(SELECT 1 FROM labels l WHERE l.message=m.id AND l.label=?9))
             ORDER BY m.id DESC LIMIT ?10"
        ).map_err(storage)?;
        let ids = stmt
            .query_map(
                params![
                    self.channel,
                    before.unwrap_or(i64::MAX),
                    thread,
                    include_replies,
                    search,
                    pinned,
                    following,
                    self.user.id,
                    label,
                    limit + 1
                ],
                |r| r.get::<_, i64>(0),
            )
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        // Count only the attachments in this response. Unread counts and
        // history scans never load the media, and a single large page cannot
        // inflate a 100-message request into tens of MiB of Base64 data.
        let bytes = |message: &Value| message["image"].as_str().map_or(0, str::len);
        let mut media = root.as_ref().map_or(0, bytes);
        let mut messages = Vec::new();
        for &id in ids.iter().take(limit.into()) {
            let message = self.message(id)?;
            media += bytes(&message);
            if media > PAGE_MEDIA_LIMIT {
                break;
            }
            messages.push(message);
        }
        let cursor = if messages.len() < ids.len() {
            messages.last().map(|m| m["id"].clone())
        } else {
            None
        };
        messages.reverse();
        let latest: i64 = self
            .db
            .query_row(
                "SELECT coalesce(max(id),0) FROM messages WHERE channel=?1",
                [self.channel],
                |r| r.get(0),
            )
            .map_err(storage)?;
        let mut unread = serde_json::Map::new();
        for b in &ws.boards {
            unread.insert(b.id.clone(), json!(0));
        }
        let mut counts = self
            .db
            .prepare(
                "SELECT c.board,count(*) FROM channels c
             LEFT JOIN reads r ON r.channel=c.id AND r.actor=?2
             JOIN messages m ON m.channel=c.id AND m.id>coalesce(r.through,0)
             WHERE c.workspace=?1 AND c.archived=0 AND m.author<>?2 AND m.deleted=0
             GROUP BY c.board",
            )
            .map_err(storage)?;
        let rows = counts
            .query_map(params![ws.id, self.user.id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })
            .map_err(storage)?;
        for row in rows {
            let (id, count) = row.map_err(storage)?;
            if let Some(value) = unread.get_mut(&id) {
                *value = json!(count);
            }
        }
        Ok(
            json!({"workspace":ws.id,"board":board,"user":self.user.id,"role":self.user.role,
            "messages":messages,"root":root,"before":cursor,"latest":latest,"unread":unread,"read":self.read}),
        )
    }

    fn post(
        &self,
        text: &str,
        thread: Option<i64>,
        task: Option<&str>,
        key: Option<&str>,
        image: Option<&str>,
    ) -> Result<i64> {
        check_text(text, image.is_some())?;
        if let Some(data) = image {
            check_image(data)?;
        }
        let mut token = None;
        let mut fingerprint = None;
        if let Some(key) = key {
            check_tag(key, 256)?;
            let digest = Sha256::digest(key).to_vec();
            let mut hasher = Sha256::new();
            hasher.update(json!([thread, text, task]).to_string());
            if let Some(image) = image {
                hasher.update(image.as_bytes());
            }
            let hash = hasher.finalize().to_vec();
            let previous = self
                .db
                .query_row(
                    "SELECT id,fingerprint FROM messages
                 WHERE channel=?1 AND author=?2 AND request_key=?3",
                    params![self.channel, self.user.id, digest],
                    |r| Ok((r.get(0)?, r.get::<_, Vec<u8>>(1)?)),
                )
                .optional()
                .map_err(storage)?;
            if let Some((id, old)) = previous {
                if old != hash {
                    return Err("That key was already used for a different message.".into());
                }
                return Ok(id);
            }
            token = Some(digest);
            fingerprint = Some(hash);
        }
        if let Some(root) = thread {
            let valid: bool = self
                .db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM messages
                 WHERE channel=?1 AND id=?2 AND thread IS NULL AND deleted=0)",
                    params![self.channel, root],
                    |r| r.get(0),
                )
                .map_err(storage)?;
            if !valid {
                return Err("Reply to an existing root message in this channel.".into());
            }
        }
        self.db.execute(
            "INSERT INTO messages(channel,thread,author,name,body,searchable,task,request_key,fingerprint)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                self.channel,thread,self.user.id,self.user.name,text,text.to_lowercase(),
                task,token,fingerprint
            ]
        ).map_err(storage)?;
        let id = self.db.last_insert_rowid();
        if let Some(image) = image {
            self.db
                .execute(
                    "INSERT INTO attachments(message,image) VALUES(?1,?2)",
                    params![id, image],
                )
                .map_err(storage)?;
        }
        Ok(id)
    }

    fn apply(&mut self, request: &Request) -> Result<Value> {
        use Request::*;
        let id = match request {
            Post {
                text,
                thread,
                task,
                key,
                image,
                ..
            } => {
                let id = self.post(
                    text,
                    *thread,
                    task.as_deref(),
                    key.as_deref(),
                    image.as_deref(),
                )?;
                return self.message(id);
            }
            Read { through, .. } => {
                if *through != 0 {
                    let valid: bool = self
                        .db
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM messages WHERE channel=?1 AND id=?2)",
                            params![self.channel, through],
                            |r| r.get(0),
                        )
                        .map_err(storage)?;
                    if !valid {
                        return Err(UNKNOWN.into());
                    }
                }
                self.db.execute(
                    "INSERT INTO reads(channel,actor,through) VALUES(?1,?2,?3)
                     ON CONFLICT(channel,actor) DO UPDATE SET through=max(through,excluded.through)",
                    params![self.channel,self.user.id,through]
                ).map_err(storage)?;
                self.read = self.read.max(*through);
                return Ok(Value::Null);
            }
            Edit { id, .. }
            | Delete { id, .. }
            | Pin { id, .. }
            | React { id, .. }
            | Follow { id, .. }
            | Label { id, .. } => *id,
        };
        let (author, version, reply, has_image): (String, i64, bool, bool) = self
            .db
            .query_row(
                "SELECT author,version,thread IS NOT NULL,
                EXISTS(SELECT 1 FROM attachments WHERE message=?2)
             FROM messages WHERE channel=?1 AND id=?2 AND deleted=0",
                params![self.channel, id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(storage)?
            .ok_or(UNKNOWN)?;
        match request {
            Edit {
                version: expected, ..
            }
            | Delete {
                version: expected, ..
            } => {
                let moderate = matches!(request, Delete { .. })
                    && matches!(self.user.role.as_str(), "owner" | "admin");
                if author != self.user.id && !moderate {
                    return Err(FORBIDDEN.into());
                }
                if *expected != version {
                    return Err("Message changed. Refresh before editing or deleting.".into());
                }
                if let Edit { text, .. } = request {
                    check_text(text, has_image)?;
                    self.db
                        .execute(
                            "UPDATE messages SET body=?3,searchable=?4,edited=unixepoch(),
                         version=version+1 WHERE channel=?1 AND id=?2",
                            params![self.channel, id, text, text.to_lowercase()],
                        )
                        .map_err(storage)?;
                } else {
                    // Keep the root id and delivery key so replies remain readable
                    // and a late retry cannot re-create a deleted post.
                    self.db
                        .execute(
                            "UPDATE messages SET body='',searchable='',task=NULL,pinned=0,
                         deleted=1,version=version+1 WHERE channel=?1 AND id=?2",
                            params![self.channel, id],
                        )
                        .map_err(storage)?;
                    for sql in [
                        "DELETE FROM attachments WHERE message=?1",
                        "DELETE FROM follows WHERE message=?1",
                        "DELETE FROM labels WHERE message=?1",
                        "DELETE FROM reactions WHERE message=?1",
                    ] {
                        self.db.execute(sql, [id]).map_err(storage)?;
                    }
                }
            }
            Follow { active, .. } => {
                if reply {
                    return Err("Follow the root message of this thread.".into());
                }
                self.db
                    .execute(
                        if *active {
                            "INSERT OR IGNORE INTO follows(message,actor) VALUES(?1,?2)"
                        } else {
                            "DELETE FROM follows WHERE message=?1 AND actor=?2"
                        },
                        params![id, self.user.id],
                    )
                    .map_err(storage)?;
            }
            Pin { active, .. } => {
                self.db
                    .execute(
                        "UPDATE messages SET pinned=?3 WHERE channel=?1 AND id=?2",
                        params![self.channel, id, active],
                    )
                    .map_err(storage)?;
            }
            Label { label, active, .. } => {
                check_tag(label, 64)?;
                self.db
                    .execute(
                        if *active {
                            "INSERT OR IGNORE INTO labels(message,label) VALUES(?1,?2)"
                        } else {
                            "DELETE FROM labels WHERE message=?1 AND label=?2"
                        },
                        params![id, label],
                    )
                    .map_err(storage)?;
                let n: i64 = self
                    .db
                    .query_row("SELECT count(*) FROM labels WHERE message=?1", [id], |r| {
                        r.get(0)
                    })
                    .map_err(storage)?;
                if n > 32 {
                    return Err("Use at most 32 labels per message.".into());
                }
            }
            React { emoji, active, .. } => {
                check_tag(emoji, 32)?;
                if emoji.chars().any(char::is_whitespace) {
                    return Err("Choose one reaction without spaces.".into());
                }
                self.db
                    .execute(
                        if *active {
                            "INSERT OR IGNORE INTO reactions(message,emoji,actor) VALUES(?1,?2,?3)"
                        } else {
                            "DELETE FROM reactions WHERE message=?1 AND emoji=?2 AND actor=?3"
                        },
                        params![id, emoji, self.user.id],
                    )
                    .map_err(storage)?;
                let n: i64 = self
                    .db
                    .query_row(
                        "SELECT count(DISTINCT emoji) FROM reactions WHERE message=?1",
                        [id],
                        |r| r.get(0),
                    )
                    .map_err(storage)?;
                if n > 64 {
                    return Err("Use at most 64 distinct reactions per message.".into());
                }
            }
            Post { .. } | Read { .. } => unreachable!(),
        }
        self.message(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::service::Template;
    use std::sync::Barrier;

    fn fixture() -> (tempfile::TempDir, Service) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("factory.yaml");
        std::fs::write(&path, Template::Support.definition()).unwrap();
        let service = Service::open(&path).unwrap();
        (dir, service)
    }

    fn call(app: &Service, actor: Option<&User>, body: Value) -> Result<Value> {
        let action = serde_json::from_value(body).unwrap();
        if let Some(user) = actor {
            app.execute_as(user, action)
        } else {
            app.execute(action)
        }
    }

    fn page(app: &Service, actor: Option<&User>, mut filters: Value) -> Result<Value> {
        filters["action"] = json!("messages");
        filters
            .as_object_mut()
            .unwrap()
            .entry("workspace")
            .or_insert(json!("studio"));
        filters
            .as_object_mut()
            .unwrap()
            .entry("board")
            .or_insert(json!("inbox"));
        call(app, actor, filters)
    }

    fn write(app: &Service, actor: Option<&User>, mut request: Value) -> Result<Value> {
        request
            .as_object_mut()
            .unwrap()
            .entry("board")
            .or_insert(json!("inbox"));
        call(
            app,
            actor,
            json!({"action":"discussion","workspace":"studio","request":request}),
        )
    }

    #[test]
    fn image_posts_are_validated_budgeted_and_removed_on_delete() {
        let (dir, app) = fixture();
        let mut bytes = vec![];
        {
            let mut encoder = png::Encoder::new(&mut bytes, 384, 384);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.set_compression(png::Compression::NoCompression);
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&vec![25; 384 * 384 * 3])
                .unwrap();
        }
        let file = dir.path().join("sample.png");
        std::fs::write(&file, &bytes).unwrap();
        let image = upload(file.to_str().unwrap()).unwrap();
        for invalid in [
            file.display().to_string(),
            "https://example.invalid/remote.png".into(),
            "data:image/svg+xml;base64,PHN2Zy8+".into(),
            "data:image/png;base64,!".into(),
            image.replace("image/png", "image/jpeg"),
            format!(
                "data:image/png;base64,{}",
                STANDARD.encode(vec![0; IMAGE_LIMIT + 1])
            ),
        ] {
            assert!(write(&app, None, json!({"operation":"post","image":invalid})).is_err());
        }
        assert!(write(&app, None, json!({"operation":"post"})).is_err());
        assert_eq!(page(&app, None, json!({})).unwrap()["messages"], json!([]));
        let post = |key: usize| {
            write(
                &app,
                None,
                json!({"operation":"post","image":image,"key":key.to_string()}),
            )
            .unwrap()["message"]
                .clone()
        };
        for k in 0..4 {
            assert!(post(k)["image"] == image);
        }
        let id = post(0)["id"].clone();
        assert!(
            write(
                &app,
                None,
                json!({"operation":"post","text":"different","key":"0"})
            )
            .is_err()
        );
        let latest = page(&app, None, json!({})).unwrap();
        assert_eq!(latest["messages"].as_array().unwrap().len(), 3);
        let older = page(&app, None, json!({"before":latest["before"]})).unwrap();
        assert_eq!(older["messages"].as_array().unwrap().len(), 1);
        assert_eq!(older["messages"][0]["id"], id);
        let edited = write(
            &app,
            None,
            json!({"operation":"edit","id":id,"version":1,"text":"caption"}),
        )
        .unwrap();
        assert!(edited["message"]["image"] == image);
        write(
            &app,
            None,
            json!({"operation":"delete","id":id,"version":2}),
        )
        .unwrap();
        let deleted = post(0);
        assert_eq!(deleted["deleted"], true);
        assert!(deleted.get("image").is_none());
        let db = Connection::open(app.directory.join("discussion.sqlite3")).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM attachments", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            3
        );
        db.execute_batch("DROP TABLE attachments").unwrap();
        assert!(
            page(&app, None, json!({})).unwrap()["messages"][0]
                .get("image")
                .is_none()
        );
    }

    #[test]
    fn scoped_keys_and_versioned_edits_serialize_across_connections() {
        let (_dir, first) = fixture();
        let second = Service::open(&first.path).unwrap();
        let path = first.directory.join("discussion.sqlite3");
        let empty = page(&first, None, json!({})).unwrap();
        assert_eq!(empty["messages"], json!([]));
        assert!(!path.exists());
        let barrier = Barrier::new(2);
        let post = |app: &Service| {
            barrier.wait();
            write(
                app,
                None,
                json!({"operation":"post","text":"original","key":"one"}),
            )
            .unwrap()
        };
        let id = std::thread::scope(|scope| {
            let pending = scope.spawn(|| post(&first));
            let other = post(&second);
            let saved = pending.join().unwrap();
            assert_eq!(saved, other);
            saved["message"]["id"].clone()
        });
        assert!(
            write(
                &first,
                None,
                json!({"operation":"post","text":"another","key":"one"})
            )
            .is_err()
        );
        let edit = |app: &Service, text: &str| {
            barrier.wait();
            write(
                app,
                None,
                json!({"operation":"edit","text":text,"id":id,"version":1}),
            )
        };
        std::thread::scope(|scope| {
            let pending = scope.spawn(|| edit(&first, "one"));
            let other = edit(&second, "two");
            assert_ne!(pending.join().unwrap().is_ok(), other.is_ok());
        });
        let refreshed = Service::open(&first.path).unwrap();
        let result = page(&refreshed, None, json!({})).unwrap();
        assert_eq!(result["messages"].as_array().unwrap().len(), 1);
        assert_eq!(result["messages"][0]["version"], 2);
        assert_eq!(result["messages"][0]["author"], "local");
        assert!(
            write(
                &first,
                None,
                json!({"operation":"delete","id":id,"version":1})
            )
            .is_err()
        );
        let other = call(
            &first,
            None,
            json!({"action":"discussion","workspace":"sandbox","request":{
                "operation":"post","board":"inbox","text":"private","key":"one"
            }}),
        )
        .unwrap();
        let hidden = &other["message"]["id"];
        assert_ne!(hidden, &id);
        assert!(page(&first, None, json!({"thread":hidden})).is_err());
        assert!(write(&first, None, json!({"operation":"read","through":hidden})).is_err());
        assert!(
            write(
                &first,
                None,
                json!({"operation":"post","thread":hidden,"text":"invalid"})
            )
            .is_err()
        );
        assert!(
            write(
                &first,
                None,
                json!({"operation":"pin","id":hidden,"active":true})
            )
            .is_err()
        );
        assert_eq!(page(&first, None, json!({})).unwrap(), result);
    }

    #[test]
    fn thread_filters_pagination_and_task_links_do_not_change_work() {
        let (_dir, app) = fixture();
        let cfg = app.config().unwrap();
        let task = app
            .runtime
            .enqueue(
                cfg.workspace("studio").unwrap(),
                "inbox",
                "Original task",
                None,
            )
            .unwrap();
        let before = app.state().unwrap();
        let post = |fields| write(&app, None, fields).map(|result| result["message"].clone());
        let fetch = |fields| page(&app, None, fields).map(|result| result["messages"].clone());
        let root =
            post(json!({"operation":"post","text":"Draft","task":task.id,"key":"stable"})).unwrap();
        let id = &root["id"];
        assert_eq!(root["task"], task.id);
        assert!(
            post(json!({"operation":"post","board":"specs","text":"wrong board","task":task.id}))
                .is_err()
        );
        assert!(
            call(
                &app,
                None,
                json!({"action":"discussion","workspace":"sandbox","request":{
                    "operation":"post","board":"inbox","text":"wrong workspace","task":task.id
                }})
            )
            .is_err()
        );
        let next = post(json!({"operation":"post","text":"newer"})).unwrap();
        let reply = post(json!({"operation":"post","thread":id,"text":"CAFÉ 100%_"})).unwrap();
        let reply_id = &reply["id"];
        assert_eq!(reply["thread"], *id);
        assert!(post(json!({"operation":"post","thread":reply_id,"text":"nested"})).is_err());
        assert!(page(&app, None, json!({"thread":reply_id})).is_err());
        let recent = page(&app, None, json!({"limit":1})).unwrap();
        assert_eq!(recent["latest"], *reply_id);
        assert_eq!(recent["messages"], json!([next]));
        let older = page(&app, None, json!({"limit":1,"before":recent["before"]})).unwrap();
        assert_eq!(older["before"], Value::Null);
        assert_eq!(older["messages"][0]["replies"], 1);
        assert_eq!(
            fetch(json!({"search":"café 100%_"})).unwrap(),
            json!([reply])
        );
        assert_eq!(fetch(json!({"search":"%' OR 1=1"})).unwrap(), json!([]));
        assert_eq!(fetch(json!({"thread":id})).unwrap(), json!([reply]));
        assert!(fetch(json!({"limit":101})).is_err());
        assert!(fetch(json!({"before":0})).is_err());
        for active in [true, true, false] {
            for request in [
                json!({"operation":"follow","id":id,"active":active}),
                json!({"operation":"pin","id":reply_id,"active":active}),
                json!({"operation":"label","id":reply_id,"label":"Editorial","active":active}),
                json!({"operation":"react","id":reply_id,"emoji":"🎉","active":active}),
            ] {
                post(request).unwrap();
            }
            let following = fetch(json!({"following":true})).unwrap();
            assert_eq!(following.as_array().unwrap().len(), usize::from(active));
            let filtered =
                fetch(json!({"pinned":true,"label":"editorial","following":true})).unwrap();
            if active {
                assert_eq!(filtered[0]["id"], *reply_id);
                assert_eq!(filtered[0]["labels"], json!(["Editorial"]));
                assert_eq!(
                    filtered[0]["reactions"],
                    json!([{"emoji":"🎉","count":1,"mine":true}])
                );
            } else {
                assert_eq!(filtered, json!([]));
                assert_eq!(fetch(json!({"thread":id})).unwrap(), json!([reply]));
            }
        }
        assert_eq!(app.state().unwrap(), before);
    }

    #[test]
    fn live_roles_private_read_markers_and_moderation() {
        let (_dir, app) = fixture();
        let auth = app.auth().unwrap();
        let password = "randomly picked synthetic password";
        let owner = auth
            .user(&auth.setup("Owner", "owner@example.org", password).unwrap())
            .unwrap()
            .unwrap();
        let join = |email: &str, role: &str| {
            let invitation = auth.invite("studio", email, role).unwrap();
            let token = auth.accept(&invitation, role, email, password).unwrap();
            auth.user(&token).unwrap().unwrap()
        };
        let writer = join("editor@example.org", "editor");
        let moderator = join("admin@example.org", "admin");
        let reader = join("viewer@example.org", "viewer");
        let read = |user: &User| page(&app, Some(user), json!({})).unwrap();
        let send = |user: &User, request| write(&app, Some(user), request);
        let post = json!({"operation":"post","text":"Original","key":"post"});
        let root = send(&writer, post.clone()).unwrap();
        let id = &root["message"]["id"];
        assert_eq!(root["message"]["name"], writer.name);
        assert_eq!(root["message"]["author"], writer.id);
        assert_eq!(page(&app, None, json!({})).unwrap()["user"], owner.id);
        assert!(page(&app, Some(&reader), json!({"workspace":"sandbox"})).is_err());
        assert_eq!(read(&reader)["unread"]["inbox"], 1);
        assert_eq!(read(&writer)["unread"]["inbox"], 0);
        assert!(!read(&reader).to_string().contains("@example.org"));
        assert_eq!(send(&reader, post.clone()).unwrap_err(), FORBIDDEN);
        assert_eq!(
            send(
                &reader,
                json!({"operation":"react","id":id,"emoji":"👍","active":true})
            )
            .unwrap_err(),
            FORBIDDEN
        );
        let reply = send(
            &owner,
            json!({"operation":"post","thread":id,"text":"reply"}),
        )
        .unwrap();
        let last = &reply["message"]["id"];
        assert_eq!(read(&reader)["unread"]["inbox"], 2);
        assert_eq!(read(&reader)["messages"][0]["unread"], 1);
        send(&reader, json!({"operation":"read","through":id})).unwrap();
        assert_eq!(read(&reader)["unread"]["inbox"], 1);
        send(&reader, json!({"operation":"read","through":last})).unwrap();
        send(&reader, json!({"operation":"read","through":id})).unwrap();
        assert_eq!(read(&reader)["unread"]["inbox"], 0);
        assert_eq!(read(&reader)["read"], *last);
        assert_eq!(read(&writer)["unread"]["inbox"], 1);
        assert_eq!(read(&owner)["unread"]["inbox"], 1);
        let vote = json!({"operation":"react","id":id,"emoji":"👍","active":true});
        send(&writer, vote.clone()).unwrap();
        send(&owner, vote).unwrap();
        assert_eq!(
            read(&reader)["messages"][0]["reactions"],
            json!([{"emoji":"👍","count":2,"mine":false}])
        );
        assert_eq!(read(&owner)["messages"][0]["reactions"][0]["mine"], true);
        assert_eq!(
            send(
                &moderator,
                json!({"operation":"edit","id":id,"text":"impersonation","version":1})
            )
            .unwrap_err(),
            FORBIDDEN
        );
        assert_eq!(
            send(&writer, json!({"operation":"delete","id":last,"version":1})).unwrap_err(),
            FORBIDDEN
        );
        let removed = send(
            &moderator,
            json!({"operation":"delete","id":id,"version":1}),
        )
        .unwrap();
        assert_eq!(removed["message"]["deleted"], true);
        assert_eq!(removed["message"]["text"], "");
        assert_eq!(removed["message"]["reactions"], json!([]));
        assert_eq!(send(&writer, post.clone()).unwrap(), removed);
        assert_eq!(read(&reader)["messages"][0]["replies"], 1);
        assert_eq!(
            page(&app, Some(&reader), json!({"thread":id})).unwrap()["messages"][0]["text"],
            "reply"
        );
        assert_eq!(read(&owner)["unread"]["inbox"], 0);
        auth.set_role("studio", &writer.id, "viewer").unwrap();
        assert_eq!(send(&writer, post).unwrap_err(), FORBIDDEN);
        auth.remove("studio", &reader.id).unwrap();
        assert_eq!(page(&app, Some(&reader), json!({})).unwrap_err(), FORBIDDEN);
    }

    #[test]
    fn recycled_channel_ids_cannot_expose_previous_history() {
        let (_dir, app) = fixture();
        let base = app.config().unwrap();
        let mut renamed = base.clone();
        renamed.workspaces[1].boards[0].name = "Updated display name".into();
        let body = json!({"action":"discussion","workspace":"sandbox","request":{
            "operation":"post","board":"inbox","text":"old history","key":"stable"
        }});
        let first = call(&app, None, body.clone()).unwrap();
        app.save(base, renamed.clone()).unwrap();
        let list = || page(&app, None, json!({"workspace":"sandbox"}));
        assert_eq!(list().unwrap()["messages"][0], first["message"]);
        let mut removed = renamed.clone();
        removed.workspaces[1].boards.clear();
        app.save(renamed.clone(), removed.clone()).unwrap();
        assert!(list().is_err());
        app.save(removed, renamed).unwrap();
        assert_eq!(list().unwrap()["messages"], json!([]));
        let second = call(&app, None, body).unwrap();
        assert_ne!(first["message"]["id"], second["message"]["id"]);
    }
}
