//! A listener belongs to a running Factory host. Configuration is never read
//! from a project as a command line and is never restored on restart.
use super::{Service, board_sync};
use crate::model::Workspace;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    env,
    path::Path,
    process::{Child, Command, Stdio},
    sync::{Mutex, mpsc},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Status { workspace: String, board: String },
    Start(Route),
    Stop { workspace: String, board: String },
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Route {
    pub workspace: String,
    pub board: String,
    pub scope: String,
    pub remote: String,
    pub channel: String,
    pub sync_source: Option<String>,
    #[serde(default)]
    pub publish: Vec<String>,
}

fn is_channel(path: &str) -> bool {
    path.len() <= 2048
        && path.split('/').all(|part| {
            part.starts_with(|c: char| c.is_ascii_alphanumeric())
                && part.bytes().all(|c| {
                    c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'-' | b'_')
                })
        })
}

impl Route {
    fn validate(&self, ws: &Workspace) -> Result<(), String> {
        if self.scope.len() > 128
            || !self.scope.starts_with(|c: char| c.is_ascii_alphanumeric())
            || !self
                .scope
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            || self.remote.is_empty()
            || self.remote != self.remote.trim()
            || self.remote.encode_utf16().count() > 64
            || self.remote.contains('/')
            || self.remote.chars().any(char::is_control)
            || !is_channel(&self.channel)
        {
            return Err(
                "Provide an exact Vercel team, board name and lowercase channel path.".into(),
            );
        }
        if let Some(key) = &self.sync_source
            && (key.len() > 128
                || key == "board"
                || key.matches('/').count() > 1
                || key.split('/').any(|part| {
                    part.is_empty()
                        || !part
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
                }))
        {
            return Err("Choose the exact source key from a synced root message.".into());
        }
        if !ws.boards.iter().any(|b| b.id == self.board)
            || !ws
                .agents()
                .any(|a| a.enabled && a.watches.contains(&self.board))
        {
            return Err("Select an input board watched by an enabled agent.".into());
        }
        if self.publish.len() > 64 {
            return Err("Use at most 64 output mappings.".into());
        }
        let mut outputs = HashSet::new();
        for mapping in &self.publish {
            let (id, channel) = mapping
                .split_once('=')
                .ok_or("Use board=channel for each output.")?;
            if !outputs.insert(id)
                || !ws.boards.iter().any(|b| b.id == id)
                || ws.agents().any(|a| a.watches.iter().any(|b| b == id))
                || !is_channel(channel)
                || self.channel == channel
            {
                return Err(
                    "Map each unwatched output once to a channel other than the input.".into(),
                );
            }
        }
        Ok(())
    }

    fn key(&self) -> (String, String) {
        (self.workspace.clone(), self.board.clone())
    }

    fn overlaps(&self, other: &Self) -> bool {
        let writes = |a: &Self, b: &Self| {
            a.publish.iter().any(|p| {
                p.split_once('=')
                    .is_some_and(|(_, target)| target == b.channel)
            })
        };
        self.key() == other.key()
            || (self.scope.eq_ignore_ascii_case(&other.scope)
                && self.remote.eq_ignore_ascii_case(&other.remote)
                && (self.channel == other.channel || writes(self, other) || writes(other, self)))
    }

    fn command(&self, config: &Path) -> Result<Command, String> {
        if env::var_os("BOARD_URL").is_some() {
            return Err("Unset BOARD_URL on the Factory host before starting a listener.".into());
        }
        let mut cmd = Command::new(super::update::executable()?);
        cmd.env_clear()
            .arg("--config")
            .arg(config)
            .args(["board", "run"]);
        for name in [
            "HOME",
            "PATH",
            "XDG_CONFIG_HOME",
            "VERCEL_AUTH_TOKEN",
            "VERCEL_OIDC_TOKEN",
            "BOARD_TOKEN",
        ] {
            if let Some(value) = env::var_os(name) {
                cmd.env(name, value);
            }
        }
        if let Some(path) = env::var_os("FACTORY_SESSIONS") {
            cmd.env(
                "FACTORY_SESSIONS",
                Path::new(&path)
                    .canonicalize()
                    .map_err(|_| "Check FACTORY_SESSIONS on this host.")?,
            );
        }
        for (key, value) in [
            ("workspace", &self.workspace),
            ("board", &self.board),
            ("scope", &self.scope),
            ("remote", &self.remote),
            ("channel", &self.channel),
        ] {
            cmd.arg(format!("--{key}={value}"));
        }
        if let Some(key) = &self.sync_source {
            cmd.arg(format!("--sync-source={key}"));
        }
        for mapping in &self.publish {
            cmd.arg(format!("--publish={mapping}"));
        }
        Ok(cmd)
    }
}

struct Process(Child);

#[cfg(unix)]
fn signal_group(pid: u32, signal: i32) {
    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    if let Ok(id @ 1..) = i32::try_from(pid) {
        // SAFETY: process_group(0) created a separate group led by this
        // child. Negating that positive PID targets only its group.
        unsafe {
            kill(-id, signal);
        }
    }
}

impl Process {
    fn watch(mut self, stop: mpsc::Receiver<()>) {
        while matches!(self.0.try_wait(), Ok(None)) {
            if !matches!(
                stop.recv_timeout(Duration::from_millis(100)),
                Err(mpsc::RecvTimeoutError::Timeout)
            ) {
                break;
            }
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if matches!(self.0.try_wait(), Ok(Some(_))) {
            return;
        }
        #[cfg(unix)]
        {
            signal_group(self.0.id(), 15);
            let start = Instant::now();
            while start.elapsed() < Duration::from_secs(2) {
                if matches!(self.0.try_wait(), Ok(Some(_))) {
                    return;
                }
                thread::sleep(Duration::from_millis(25));
            }
            signal_group(self.0.id(), 9);
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Listener {
    route: Route,
    stop: mpsc::Sender<()>,
    handle: JoinHandle<()>,
}

impl Listener {
    fn status(&self) -> Value {
        let running = !self.handle.is_finished();
        let mut reply = json!(self.route);
        reply["running"] = json!(running);
        reply["state"] = json!(if running { "running" } else { "failed" });
        reply["message"] = json!(if running {
            "Listener running on this host. Check Board to confirm delivery."
        } else {
            "Listener exited. Check setup, Vercel access and routing before restarting."
        });
        reply
    }
    fn stop(self) {
        let _ = self.stop.send(());
        let _ = self.handle.join();
    }
}

#[derive(Default)]
struct Inner {
    closing: bool,
    entries: BTreeMap<(String, String), Listener>,
}

#[derive(Default)]
pub struct Registry(Mutex<Inner>);

impl Registry {
    fn start(&self, route: Route, mut command: Command) -> Result<Value, String> {
        let mut inner = self
            .0
            .lock()
            .map_err(|_| "Listener registry unavailable.")?;
        if inner.closing {
            return Err("Factory is shutting down.".into());
        }
        if inner
            .entries
            .values()
            .any(|job| !job.handle.is_finished() && job.route.overlaps(&route))
        {
            return Err("An active listener already uses this input or would feed this route. Stop it first.".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let child = Process(
            command
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|_| "Could not launch the Board listener.")?,
        );
        let (stop, rx) = mpsc::channel();
        let handle = thread::Builder::new()
            .name("factory-board".into())
            .spawn(move || child.watch(rx))
            .map_err(|_| "Could not monitor the Board listener.")?;
        let key = route.key();
        let job = Listener {
            route,
            stop,
            handle,
        };
        let reply = job.status();
        inner.entries.insert(key, job);
        Ok(reply)
    }

    fn state(&self, workspace: String, board: String, stop: bool) -> Result<Value, String> {
        // A route may outlive its workspace definition. Keep status and stop
        // available by ID without echoing arbitrary text into CLI output.
        if [&workspace, &board].iter().any(|id| {
            id.is_empty()
                || id.len() > 96
                || !id.bytes().all(|c| {
                    c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b'-')
                })
        }) {
            return Err("Use valid workspace and board IDs.".into());
        }
        let key = (workspace, board);
        let mut inner = self
            .0
            .lock()
            .map_err(|_| "Listener registry unavailable.")?;
        if stop {
            if let Some(job) = inner.entries.remove(&key) {
                job.stop()
            }
        } else if let Some(job) = inner.entries.get(&key) {
            return Ok(job.status());
        }
        Ok(
            json!({"workspace":key.0,"board":key.1,"running":false,"state":"stopped","message":"No listener is running for this board."}),
        )
    }

    /// True while any listener may hold a remote claim.
    pub(super) fn active(&self) -> bool {
        let inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        inner.entries.values().any(|job| !job.handle.is_finished())
    }

    pub fn shutdown(&self) {
        let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        inner.closing = true;
        let jobs = std::mem::take(&mut inner.entries);
        drop(inner);
        for job in jobs.values() {
            let _ = job.stop.send(());
        }
        for job in jobs.into_values() {
            job.stop()
        }
    }
}

impl Drop for Registry {
    fn drop(&mut self) {
        self.shutdown()
    }
}

impl Service {
    pub fn listener(&self, request: Request) -> Result<Value, String> {
        match request {
            Request::Status { workspace, board } => self.listeners.state(workspace, board, false),
            Request::Stop { workspace, board } => self.listeners.state(workspace, board, true),
            Request::Start(route) => {
                route.validate(self.config()?.workspace(&route.workspace)?)?;
                let setup = self.board_sync(board_sync::Request::Status {})?;
                if setup["installed"] != true || setup["node"] != true {
                    return Err("Set up Vercel Board on this host first.".into());
                }
                let cmd = route.command(&self.path)?;
                self.listeners.start(route, cmd)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Config;

    fn sample() -> Route {
        let request: Request = serde_json::from_value(json!({
            "operation":"start","workspace":"studio","board":"inbox",
            "scope":"example","remote":"General","channel":"issues",
            "sync_source":"www/linear","publish":["resolved=results"]
        }))
        .unwrap();
        let Request::Start(route) = request else {
            unreachable!()
        };
        route
    }

    #[test]
    fn only_exact_validated_routes_are_accepted() {
        let cfg = Config::parse(include_bytes!("../../examples/support/factory.yaml")).unwrap();
        let ws = cfg.workspace("studio").unwrap();
        let mut route = sample();
        route.validate(ws).unwrap();
        let mut raw = json!(route);
        raw["operation"] = json!("start");
        raw["command"] = json!("arbitrary");
        assert!(serde_json::from_value::<Request>(raw).is_err());
        for target in [
            "inbox=sent",
            "missing=sent",
            "resolved=issues",
            "resolved=bad/",
            "resolved=UPPER",
        ] {
            route.publish = vec![target.into()];
            assert!(route.validate(ws).is_err());
        }
        route.publish.clear();
        route.board = "resolved".into();
        assert!(route.validate(ws).is_err());
        route.board = "inbox".into();
        route.sync_source = Some("*".into());
        assert!(route.validate(ws).is_err());
    }

    #[test]
    fn rejects_remote_input_aliases_and_feedback() {
        let mut other = sample();
        other.workspace = "other".into();
        assert!(other.overlaps(&sample()));
        other.channel = "results".into();
        assert!(other.overlaps(&sample()));
        other.channel = "support".into();
        assert!(!other.overlaps(&sample()));
        other.publish = vec!["out=issues".into()];
        assert!(other.overlaps(&sample()));
    }

    #[cfg(unix)]
    fn fake() -> Command {
        let mut cmd = Command::new("/bin/sleep");
        cmd.env_clear().arg("30");
        cmd
    }

    #[cfg(unix)]
    #[test]
    fn process_is_scoped_stoppable_and_cannot_restart_after_shutdown() {
        let registry = Registry::default();
        let read = |ws: &str, stop| registry.state(ws.into(), "inbox".into(), stop).unwrap();
        assert_eq!(read("studio", false)["state"], "stopped");
        let started = registry.start(sample(), fake()).unwrap();
        assert_eq!(started["running"], true);
        assert!(registry.start(sample(), fake()).is_err());
        assert_eq!(read("other", true)["running"], false);
        assert_eq!(read("studio", false)["running"], true);
        assert_eq!(read("studio", true)["state"], "stopped");
        assert_eq!(read("studio", true)["running"], false);
        registry.start(sample(), fake()).unwrap();
        registry.shutdown();
        assert_eq!(read("studio", false)["running"], false);
        assert!(registry.start(sample(), fake()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn listener_exit_is_reaped_and_redacted() {
        let registry = Registry::default();
        let mut cmd = Command::new("/bin/echo");
        cmd.env_clear().arg("sensitive error text");
        registry.start(sample(), cmd).unwrap();
        let start = Instant::now();
        loop {
            let reply = registry
                .state("studio".into(), "inbox".into(), false)
                .unwrap();
            if !reply["running"].as_bool().unwrap() {
                assert_eq!(reply["state"], "failed");
                assert!(!reply.to_string().contains("sensitive"));
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(3));
            thread::sleep(Duration::from_millis(20));
        }
        registry.start(sample(), fake()).unwrap();
        // Dropping the registry stops the replacement as well.
    }
}
