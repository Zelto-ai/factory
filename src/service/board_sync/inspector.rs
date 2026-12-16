//! One loopback inspector per local operator and canonical project. The two
//! locks serve different lifetimes: serialize management calls, then let the
//! native child hold its own lease via its inherited stdout until it exits.
//! No PID signalling, public control endpoint or bearer URL is required.
use super::{IO_ERROR, NEED_NODE, NEED_SETUP, Request, cache, check, command, installed};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, TryLockError},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    thread,
    time::{Duration, Instant},
};

const BAD_TARGET: &str = "Choose --local or specify both --scope TEAM and --remote BOARD with an existing Vercel board name.";
const START_FAILED: &str =
    "Could not open Board inspector. Check the Board installation, local storage or Vercel access.";
const BUSY: &str = "Another board is open. Stop its inspector before switching boards.";

#[derive(PartialEq, Serialize, Deserialize)]
struct Target {
    local: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    scope: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    remote: Option<String>,
}

impl Target {
    fn validate(&self) -> Result<(), String> {
        match (&self.scope, &self.remote, self.local) {
            (None, None, true) => Ok(()),
            (Some(scope), Some(name), false)
                if scope.len() <= 128
                    && scope.starts_with(|c: char| c.is_ascii_alphanumeric())
                    && scope
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                    && check(name).is_ok()
                    && name.encode_utf16().count() <= 64
                    && !name.contains(['/', '\\']) =>
            {
                Ok(())
            }
            _ => Err(BAD_TARGET.into()),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    port: u16,
    expires_at: u64,
    #[serde(flatten)]
    target: Target,
}

impl Session {
    fn report(&self, operation: &str) -> Value {
        let mut row = json!(self.target);
        row["operation"] = json!(operation);
        row["running"] = json!(true);
        row["url"] = json!(format!("http://127.0.0.1:{}/", self.port));
        row["expiresAt"] = json!(self.expires_at);
        row
    }
}

fn private_dir(adapter: &Path, project: &Path) -> Result<PathBuf, String> {
    let key = hex::encode(Sha256::digest(project.as_os_str().as_encoded_bytes()));
    let parent = adapter.parent().ok_or(IO_ERROR)?;
    let dir = parent.join(format!("inspector-{key}"));
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    for path in [parent, dir.as_path()] {
        if path.is_symlink() {
            return Err(IO_ERROR.into());
        }
        builder.create(path).map_err(|_| IO_ERROR)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if dir.metadata().map_err(|_| IO_ERROR)?.permissions().mode() & 0o077 != 0 {
            return Err(IO_ERROR.into());
        }
    }
    Ok(dir)
}

fn open_file(dir: &Path, name: &str) -> Result<File, String> {
    let path = dir.join(name);
    if path.is_symlink() {
        return Err(IO_ERROR.into());
    }
    File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|_| IO_ERROR.into())
}

// A stale lease file after a crash is harmless. Only the child holding its
// kernel lock can keep the session live, even if a PID or port gets reused.
fn idle(file: &File) -> Result<bool, String> {
    match file.try_lock() {
        Ok(()) => Ok(true),
        Err(TryLockError::WouldBlock) => Ok(false),
        Err(_) => Err(IO_ERROR.into()),
    }
}

fn read_session(dir: &Path) -> Option<Session> {
    let mut bytes = vec![];
    File::open(dir.join("lease"))
        .ok()?
        .take(4096)
        .read_to_end(&mut bytes)
        .ok()?;
    let session: Session = serde_json::from_slice(&bytes).ok()?;
    session.target.validate().ok()?;
    (session.port > 0).then_some(session)
}

fn start(
    dir: &Path,
    adapter: &Path,
    lease: File,
    target: Target,
    parent: Option<u32>,
) -> Result<Value, String> {
    if !installed(adapter) {
        return Err(NEED_SETUP.into());
    }
    let mut cmd = command("node", adapter, !target.local)?;
    if target.local {
        cmd.env("HOME", dir);
    }
    let stop = dir.join("stop");
    if stop.try_exists().map_err(|_| IO_ERROR)? {
        fs::remove_file(stop).map_err(|_| IO_ERROR)?;
    }
    lease.set_len(0).map_err(|_| IO_ERROR)?;
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd
        .current_dir(dir)
        .arg(adapter.join("inspector.mjs"))
        .stdin(Stdio::piped())
        .stdout(lease)
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| NEED_NODE)?;
    drop(cmd);
    let mut payload = json!(target);
    payload["parent"] = json!(parent);
    let sent = child
        .stdin
        .take()
        .is_some_and(|mut input| input.write_all(payload.to_string().as_bytes()).is_ok());
    let started = Instant::now();
    while sent && started.elapsed() < Duration::from_secs(20) {
        if !matches!(child.try_wait(), Ok(None)) {
            break;
        }
        if let Some(session) = read_session(dir)
            && session.target == target
        {
            // Reap even when the launching server remains online after stop.
            thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(session.report("inspector"));
        }
        thread::sleep(Duration::from_millis(25));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(START_FAILED.into())
}

pub(super) fn operate(
    project: &Path,
    request: Request,
    parent: Option<u32>,
) -> Result<Value, String> {
    let (operation, target) = match request {
        Request::Inspector {
            scope,
            remote,
            local,
        } => {
            let target = Target {
                scope,
                remote,
                local,
            };
            target.validate()?;
            ("inspector", Some(target))
        }
        Request::InspectorStop {} => ("inspector_stop", None),
        Request::InspectorStatus {} => ("inspector_status", None),
        _ => return Err(BAD_TARGET.into()),
    };
    let adapter = super::adapter()?;
    // The app bundle is read-only. Store mutable leases in the private cache.
    let dir = private_dir(&cache()?, project)?;
    let lock = open_file(&dir, "control")?;
    lock.lock().map_err(|_| IO_ERROR)?;
    let lease = open_file(&dir, "lease")?;
    let stopped = json!({"operation":operation,"running":false});
    if idle(&lease)? {
        return match target {
            Some(target) => start(&dir, &adapter, lease, target, parent),
            None => Ok(stopped),
        };
    }
    if operation == "inspector_stop" {
        open_file(&dir, "stop")?;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(4) {
            if idle(&lease)? {
                return Ok(stopped);
            }
            thread::sleep(Duration::from_millis(50));
        }
        return Err("The inspector is still stopping. Check inspector status.".into());
    }
    let session = read_session(&dir).ok_or(START_FAILED)?;
    if target.is_some_and(|other| other != session.target) {
        return Err(BUSY.into());
    }
    Ok(session.report(operation))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn destinations_are_exclusive_and_cannot_supply_urls_or_credentials() {
        let remote = Target {
            scope: Some("team_demo".into()),
            remote: Some("Product intake".into()),
            local: false,
        };
        remote.validate().unwrap();
        for body in [
            json!({"local":false}),
            json!({"scope":"demo","remote":"A","local":true}),
            json!({"scope":"demo","remote":"https://example.invalid"}),
            json!({"scope":"team/other","remote":"A"}),
            json!({"scope":"demo","remote":" test "}),
            json!({"scope":"demo","remote":"a".repeat(65)}),
        ] {
            let mut request = body;
            request["operation"] = json!("inspector");
            let parsed: Request = serde_json::from_value(request).unwrap();
            // Invalid targets fail before any cache access, CLI or remote request.
            assert_eq!(
                operate(Path::new("fixture"), parsed, None).unwrap_err(),
                BAD_TARGET
            );
        }
        for field in ["url", "token", "port", "parent", "callback", "expiresAt"] {
            let mut request = json!({"operation":"inspector","local":true});
            request[field] = json!("unexpected");
            assert!(serde_json::from_value::<Request>(request).is_err());
        }
    }

    #[test]
    fn stale_session_metadata_never_changes_the_loopback_destination() {
        let temp = tempfile::tempdir().unwrap();
        let cache = temp.path().join("cache/board");
        let dir = private_dir(&cache, Path::new("one")).unwrap();
        assert_ne!(dir, private_dir(&cache, Path::new("two")).unwrap());
        fs::write(dir.join("lease"),br#"{"local":true,"port":1234,"expiresAt":100,"url":"https://unused.invalid","token":"private"}"#).unwrap();
        let session = read_session(&dir).unwrap().report("inspector_status");
        assert_eq!(
            session,
            json!({
                "operation":"inspector_status","running":true,"local":true,
                "url":"http://127.0.0.1:1234/","expiresAt":100
            })
        );
        let first = open_file(&dir, "lease").unwrap();
        let other = open_file(&dir, "lease").unwrap();
        assert!(idle(&first).unwrap());
        assert!(!idle(&other).unwrap());
        drop(first);
        assert!(idle(&other).unwrap());
    }
}
