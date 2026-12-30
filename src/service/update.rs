//! Replace this executable with a newer signed release. The server finishes its
//! work, swaps the binary and starts it again under the same process ID.
//! Trust comes only from the key compiled into a release build. A project
//! definition, a mirror and the release host cannot supply code.
use super::{Action, Service, err, listener_ipc, now};
use ring::signature::{ED25519, UnparsedPublicKey};
use rusqlite::{Connection, OpenFlags};
use schemars::JsonSchema;
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env,
    fs::{self, File},
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};
use tokio::{
    sync::{Notify, OwnedRwLockReadGuard, OwnedRwLockWriteGuard, RwLock},
    time::{Instant, sleep, timeout},
};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const TARGET: &str = env!("FACTORY_TARGET");
/// Base64 Ed25519 public key. The release workflow supplies it at build time.
const KEY: Option<&str> = option_env!("FACTORY_UPDATE_KEY");
const SOURCE: &str =
    "https://github.com/Zelto-ai/factory/releases/latest/download/factory-update.json";
const SOURCE_BUILD: &str =
    "This build has no release key. Update the source checkout and run scripts/install.sh --force.";
const BUSY: &str = "Factory is finishing its work before an update. Try again after it restarts.";
const LISTENING: &str = "Stop the running Board listener before installing the update.";

const ENVELOPE_BYTES: u64 = 64 * 1024;
const ARCHIVE_BYTES: u64 = 256 * 1024 * 1024;
const BINARY_BYTES: u64 = 1024 * 1024 * 1024;
const BACKUPS: usize = 3;
const FIRST_CHECK: Duration = Duration::from_secs(20);
const INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const IDLE_POLL: Duration = Duration::from_secs(5);
/// Wait this long for a natural gap before holding back new work.
const PATIENCE: Duration = Duration::from_secs(24 * 60 * 60);
const DRAIN: Duration = Duration::from_secs(30 * 60);

#[derive(
    Clone, Copy, Debug, Default, Eq, PartialEq, Deserialize, Serialize, JsonSchema, clap::ValueEnum,
)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// Install new releases when no task is running (default)
    #[default]
    Auto,
    /// Check for releases but wait for an explicit install
    Notify,
    /// Never contact the release server unless asked
    Off,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, clap::Subcommand)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    /// Show the installed version, the last check and any update in progress
    Status {},
    /// Look for a newer release without installing it
    Check {},
    /// Finish running tasks, install the latest release and restart the server (default)
    Install {},
    /// Choose whether this project's server updates itself
    Mode {
        #[arg(value_enum)]
        mode: Mode,
    },
}

#[derive(Clone, Debug, Deserialize)]
struct Artifact {
    url: String,
    sha256: String,
    size: u64,
}

#[derive(Clone, Debug, Deserialize)]
struct Release {
    version: Version,
    #[serde(default)]
    notes: String,
    artifacts: BTreeMap<String, Artifact>,
}

#[derive(Deserialize)]
struct Envelope {
    manifest: String,
    signature: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Trial {
    from: String,
    to: String,
    /// Set by the new executable before it opens the project.
    #[serde(default)]
    started: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Outcome {
    from: String,
    to: String,
    at: i64,
    ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Saved {
    mode: Mode,
    trial: Option<Trial>,
    /// A release that failed here. Install it again only on request.
    skipped: Option<String>,
    last: Option<Outcome>,
}

fn read_saved(directory: &Path) -> Result<Saved, String> {
    match fs::read(directory.join("update.json")) {
        Ok(data) => serde_json::from_slice(&data)
            .map_err(|_| "Cannot read .factory/update.json. Fix or remove it.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Saved::default()),
        Err(e) => Err(err(e)),
    }
}

fn edit_saved(directory: &Path, change: impl FnOnce(&mut Saved)) -> Result<(), String> {
    // The CLI can change the mode while a server records an outcome.
    let lock = File::create(directory.join("update.lock")).map_err(err)?;
    lock.lock().map_err(err)?;
    let mut saved = read_saved(directory)?;
    change(&mut saved);
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(err)?;
    serde_json::to_writer_pretty(&mut file, &saved).map_err(err)?;
    file.as_file().sync_all().map_err(err)?;
    file.persist(directory.join("update.json")).map_err(err)?;
    Ok(())
}

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    #[default]
    Idle,
    Downloading,
    Waiting,
    Restarting,
    Failed,
}

#[derive(Default)]
struct Progress {
    phase: Phase,
    message: String,
    latest: Option<Release>,
    checked: Option<i64>,
}

#[derive(Default)]
pub struct Updater {
    progress: Mutex<Progress>,
    requested: AtomicBool,
    closing: AtomicBool,
    wake: Notify,
    /// Shared by running work. Exclusive while an update replaces the process.
    gate: Arc<RwLock<()>>,
}

/// Where an update comes from and what it replaces.
#[derive(Clone)]
struct Source {
    url: String,
    key: Vec<u8>,
    exe: PathBuf,
}

/// Resolve this before any update. Linux reports a replaced executable as deleted.
pub(super) fn executable() -> Result<PathBuf, String> {
    static PATH: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    PATH.get_or_init(|| env::current_exe().and_then(|p| p.canonicalize()).ok())
        .clone()
        .ok_or_else(|| "Cannot locate the Factory executable.".into())
}

impl Source {
    fn current() -> Result<Self, String> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        if !cfg!(unix) {
            return Err("Automatic updates require macOS or Linux.".into());
        }
        let key = KEY.filter(|key| !key.is_empty()).ok_or(SOURCE_BUILD)?;
        Ok(Self {
            url: env::var("FACTORY_UPDATE_URL").unwrap_or_else(|_| SOURCE.into()),
            key: STANDARD
                .decode(key)
                .map_err(|_| "This build has an invalid release key.")?,
            exe: executable()?,
        })
    }

    fn release(&self) -> Result<Release, String> {
        let mut body = vec![];
        fetch(&self.url, Duration::from_secs(10))?
            .take(ENVELOPE_BYTES + 1)
            .read_to_end(&mut body)
            .map_err(|_| "Could not read the release information.")?;
        verify(&body, &self.key)
    }
}

pub(super) fn fetch(url: &str, limit: Duration) -> Result<impl Read + use<>, String> {
    use ureq::tls::{RootCerts, TlsConfig};
    // Every release is signed. Plain HTTP stays limited to a local mirror.
    let local = url.starts_with("http://127.0.0.1:");
    if !local && !url.starts_with("https://") {
        return Err("Release downloads require HTTPS.".into());
    }
    // The alternative provider adds a CMake build for post-quantum key exchange.
    // These downloads are public and their authenticity comes from our signature.
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    let tls = TlsConfig::builder()
        .root_certs(RootCerts::WebPki)
        .unversioned_rustls_crypto_provider(Arc::new(provider))
        .build();
    let agent = ureq::Agent::config_builder()
        .tls_config(tls)
        .https_only(!local)
        .user_agent("factory-updater")
        .timeout_connect(Some(Duration::from_secs(8)))
        .timeout_global(Some(limit))
        .build()
        .new_agent();
    match agent.get(url).call() {
        Ok(response) => Ok(response.into_body().into_reader()),
        Err(ureq::Error::StatusCode(404)) => {
            Err("No release is published for automatic updates yet.".into())
        }
        Err(ureq::Error::StatusCode(code)) => Err(format!("The release server returned {code}.")),
        Err(_) => Err("Could not reach the release server. Factory will try again later.".into()),
    }
}

fn verify(body: &[u8], key: &[u8]) -> Result<Release, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    const INVALID: &str = "The release information is not signed by this build's release key.";
    if body.len() as u64 > ENVELOPE_BYTES {
        return Err(INVALID.into());
    }
    let envelope: Envelope = serde_json::from_slice(body).map_err(|_| INVALID)?;
    let signature = STANDARD.decode(envelope.signature).map_err(|_| INVALID)?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(envelope.manifest.as_bytes(), &signature)
        .map_err(|_| INVALID)?;
    serde_json::from_str(&envelope.manifest)
        .map_err(|_| "This release needs a newer updater. Install it manually.".into())
}

fn newer(release: &Release) -> bool {
    Version::parse(VERSION).is_ok_and(|current| release.version > current)
}

/// Run a candidate with a bounded lifetime. It may hang or crash.
fn probe(command: &mut Command) -> Result<String, String> {
    const FAILED: &str = "The new version failed its startup check on this machine.";
    let mut output = tempfile::tempfile().map_err(err)?;
    command
        .stdin(Stdio::null())
        .stdout(output.try_clone().map_err(err)?)
        .stderr(Stdio::null());
    let started = std::time::Instant::now();
    let mut child = loop {
        match command.spawn() {
            Ok(child) => break child,
            // Another thread's child can briefly inherit the file we just wrote.
            Err(e)
                if e.kind() == std::io::ErrorKind::ExecutableFileBusy
                    && started.elapsed() < Duration::from_secs(5) =>
            {
                thread::sleep(Duration::from_millis(20));
            }
            Err(_) => return Err(FAILED.into()),
        }
    };
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < Duration::from_secs(60) => {
                thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(FAILED.into());
            }
        }
    };
    let mut text = String::new();
    output.rewind().map_err(err)?;
    output
        .take(4096)
        .read_to_string(&mut text)
        .map_err(|_| FAILED)?;
    if !status.success() {
        return Err(FAILED.into());
    }
    Ok(text)
}

fn version_of(exe: &Path) -> Option<String> {
    probe(Command::new(exe).arg("--version"))
        .ok()?
        .trim()
        .strip_prefix("factory ")
        .map(str::to_owned)
}

fn private_dir(path: &Path) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(err)
}

/// Copy the definition and every local database into a project-shaped directory.
/// SQLite takes the copy, so a concurrent CLI write cannot tear it.
fn snapshot(config: &Path, directory: &Path, target: &Path) -> Result<PathBuf, String> {
    let name = config.file_name().ok_or("Invalid project path.")?;
    let data = target.join(
        directory
            .strip_prefix(config.parent().ok_or("Invalid project path.")?)
            .map_err(err)?,
    );
    private_dir(&data)?;
    for entry in fs::read_dir(directory).map_err(err)? {
        let path = entry.map_err(err)?.path();
        if path.extension().is_none_or(|e| e != "sqlite3") || !path.is_file() {
            continue;
        }
        let copy = data.join(path.file_name().unwrap());
        let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|e| format!("Cannot back up the project: {e}"))?;
        db.busy_timeout(Duration::from_secs(10)).map_err(err)?;
        db.execute(
            "VACUUM INTO ?1",
            [copy
                .to_str()
                .ok_or("Updates require a UTF-8 project path.")?],
        )
        .map_err(|e| format!("Cannot back up the project: {e}"))?;
    }
    let copy = target.join(name);
    fs::copy(config, &copy).map_err(err)?;
    Ok(copy)
}

/// Transient failures can succeed at the next check. Others belong to the release.
enum Failure {
    Retry(String),
    Skip(String),
}
impl From<String> for Failure {
    fn from(error: String) -> Self {
        Self::Retry(error)
    }
}
impl From<&str> for Failure {
    fn from(error: &str) -> Self {
        Self::Retry(error.into())
    }
}
impl Failure {
    fn message(self) -> String {
        match self {
            Self::Retry(e) | Self::Skip(e) => e,
        }
    }
}

/// A verified executable on the installation's filesystem, ready to rename.
struct Staged {
    /// Held through exec, so servers sharing this executable take turns.
    lock: File,
    exe: PathBuf,
    version: String,
    /// None when another server already installed this release.
    file: Option<(tempfile::TempDir, PathBuf)>,
}

fn previous(exe: &Path) -> PathBuf {
    exe.with_file_name(".factory-previous")
}

/// Copy through a temporary name. Readers see the old or the new executable.
fn install_copy(source: &Path, target: &Path) -> Result<(), String> {
    let dir = target.parent().ok_or("Invalid executable path.")?;
    let temp = tempfile::Builder::new()
        .prefix(".factory-update-")
        .tempdir_in(dir)
        .map_err(|_| unwritable(dir))?;
    let copy = temp.path().join("factory");
    fs::copy(source, &copy).map_err(err)?;
    File::open(&copy).and_then(|f| f.sync_all()).map_err(err)?;
    fs::rename(&copy, target).map_err(err)
}

fn unwritable(dir: &Path) -> String {
    format!(
        "Factory cannot write to {}. Update it with the tool that installed it.",
        dir.display()
    )
}

fn unpack(archive: &Path, target: &Path) -> Result<(), String> {
    const INVALID: &str = "The release archive does not contain Factory.";
    let file = File::open(archive).map_err(err)?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(file));
    for entry in archive.entries().map_err(|_| INVALID)? {
        let entry = entry.map_err(|_| INVALID)?;
        let path = entry.path().map_err(|_| INVALID)?.into_owned();
        // Archives hold one directory. Never write to a path they name.
        if path.components().count() != 2 || path.file_name() != Some("factory".as_ref()) {
            continue;
        }
        if !entry.header().entry_type().is_file() {
            return Err(INVALID.into());
        }
        let mut options = File::options();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o755);
        }
        let mut file = options.open(target).map_err(err)?;
        let size = entry.size();
        if size > BINARY_BYTES
            || std::io::copy(&mut entry.take(BINARY_BYTES), &mut file).map_err(|_| INVALID)? != size
        {
            return Err(INVALID.into());
        }
        return file.sync_all().map_err(err);
    }
    Err(INVALID.into())
}

fn download(artifact: &Artifact, target: &Path, closing: &AtomicBool) -> Result<(), Failure> {
    const FAILED: &str = "The release download was interrupted. Factory will try again later.";
    if artifact.size > ARCHIVE_BYTES {
        return Err(Failure::Skip("The release archive is too large.".into()));
    }
    let mut body = fetch(&artifact.url, Duration::from_secs(15 * 60))?;
    let mut file = File::create(target).map_err(err)?;
    let mut hash = Sha256::new();
    let mut size = 0;
    let mut buffer = vec![0; 64 * 1024];
    loop {
        if closing.load(Ordering::Relaxed) {
            return Err("Factory is shutting down.".into());
        }
        let read = body.read(&mut buffer).map_err(|_| FAILED)?;
        if read == 0 {
            break;
        }
        size += read as u64;
        if size > artifact.size {
            break;
        }
        hash.update(&buffer[..read]);
        file.write_all(&buffer[..read]).map_err(err)?;
    }
    if size < artifact.size {
        return Err(FAILED.into());
    }
    if size != artifact.size || hex::encode(hash.finalize()) != artifact.sha256 {
        return Err(Failure::Skip(
            "The release archive does not match its signed checksum.".into(),
        ));
    }
    Ok(())
}

/// Download and check a release while the current version keeps working.
fn stage(
    source: &Source,
    release: &Release,
    project: Option<(&Path, &Path)>,
    closing: &AtomicBool,
) -> Result<Staged, Failure> {
    let version = release.version.to_string();
    let dir = source.exe.parent().ok_or("Invalid executable path.")?;
    let lock = File::create(dir.join(".factory-update.lock")).map_err(|_| unwritable(dir))?;
    lock.try_lock()
        .map_err(|_| "Another Factory process is updating this installation.")?;
    let file = if version_of(&source.exe).as_ref() == Some(&version) {
        None
    } else {
        let artifact = release.artifacts.get(TARGET).ok_or_else(|| {
            Failure::Skip(format!("Factory {version} has no build for {TARGET}."))
        })?;
        let temp = tempfile::Builder::new()
            .prefix(".factory-update-")
            .tempdir_in(dir)
            .map_err(|_| unwritable(dir))?;
        let archive = temp.path().join("archive");
        download(artifact, &archive, closing)?;
        let binary = temp.path().join("factory");
        unpack(&archive, &binary).map_err(Failure::Skip)?;
        // Keep a private installation private when updating from a shell with
        // a different umask. Never copy special or group/other write bits.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&source.exe).map_err(err)?.permissions().mode();
            fs::set_permissions(&binary, fs::Permissions::from_mode(0o700 | (mode & 0o055)))
                .map_err(err)?;
        }
        fs::remove_file(archive).map_err(err)?;
        if version_of(&binary).as_ref() != Some(&version) {
            return Err(Failure::Skip(format!(
                "Factory {version} cannot run on this machine."
            )));
        }
        Some((temp, binary))
    };
    if let Some((config, directory)) = project {
        // Open copies of the project with the new version. It may migrate them.
        let copy = tempfile::Builder::new()
            .prefix("update-check-")
            .tempdir_in(directory)
            .map_err(err)?;
        let config = snapshot(config, directory, copy.path())?;
        let binary = file.as_ref().map_or(&source.exe, |(_, path)| path);
        probe(
            Command::new(binary)
                .arg("--config")
                .arg(config)
                .arg("preflight"),
        )
        .map_err(|_| Failure::Skip(format!("Factory {version} could not open this project.")))?;
    }
    Ok(Staged {
        lock,
        exe: source.exe.clone(),
        version,
        file,
    })
}

/// When Factory made this backup. `None` for anything else in the folder.
fn backup_time(entry: &fs::DirEntry) -> Option<u64> {
    let name = entry.file_name();
    let (time, version) = name.to_str()?.split_once('-')?;
    let millis = time.len() == 13 && time.bytes().all(|b| b.is_ascii_digit());
    if !millis || Version::parse(version).is_err() || !entry.file_type().ok()?.is_dir() {
        return None;
    }
    time.parse().ok()
}

/// Keep the new backup and the latest earlier ones. The new one is not always
/// the latest by name, because the clock can go back.
fn prune(backups: &Path, new: &Path) -> Result<(), String> {
    let mut old: Vec<_> = fs::read_dir(backups)
        .map_err(err)?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            Some((backup_time(&entry)?, entry.path()))
        })
        .filter(|(_, path)| path != new)
        .collect();
    old.sort();
    for (_, path) in old.iter().rev().skip(BACKUPS - 1) {
        let _ = fs::remove_dir_all(path);
    }
    Ok(())
}

/// Keep the old executable and data, then put the new executable in place.
fn commit(staged: Staged, project: Option<(&Path, &Path)>) -> Result<File, String> {
    if let Some((config, directory)) = project {
        let backups = directory.join("backups");
        private_dir(&backups)?;
        let target = backups.join(format!(
            "{}-{VERSION}",
            chrono::Utc::now().timestamp_millis()
        ));
        if let Err(error) = snapshot(config, directory, &target) {
            let _ = fs::remove_dir_all(target);
            return Err(error);
        }
        prune(&backups, &target)?;
    }
    if staged.file.is_some() {
        install_copy(&staged.exe, &previous(&staged.exe))?;
    }
    if let Some((_, directory)) = project {
        // Record the trial first. Without the rename, the old version ignores it.
        edit_saved(directory, |saved| {
            saved.skipped = None;
            saved.trial = Some(Trial {
                from: VERSION.into(),
                to: staged.version.clone(),
                started: false,
            });
        })?;
    }
    if let Some((_dir, binary)) = staged.file {
        fs::rename(binary, &staged.exe).map_err(err)?;
    }
    Ok(staged.lock)
}

impl Updater {
    fn progress(&self) -> MutexGuard<'_, Progress> {
        self.progress.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn report(&self, phase: Phase, message: impl Into<String>) {
        let mut progress = self.progress();
        progress.phase = phase;
        progress.message = message.into();
    }

    /// Hold while a worker claims and runs a task.
    pub async fn working(&self) -> OwnedRwLockReadGuard<()> {
        self.gate.clone().read_owned().await
    }

    /// Wait for existing work before shutting down the bundled engine.
    pub async fn drain(&self) {
        drop(self.gate.write().await);
    }

    pub fn is_closing(&self) -> bool {
        self.closing.load(Ordering::Relaxed)
    }

    /// Hold for work that an HTTP response does not wait for.
    pub(super) fn hold(&self) -> Result<OwnedRwLockReadGuard<()>, String> {
        self.gate.clone().try_read_owned().map_err(|_| BUSY.into())
    }

    pub fn close(&self) {
        self.closing.store(true, Ordering::Relaxed);
    }

    fn check(&self, source: &Source) -> Result<Release, String> {
        let release = source.release()?;
        let mut progress = self.progress();
        progress.latest = Some(release.clone());
        progress.checked = Some(now());
        Ok(release)
    }

    fn status(&self, directory: Option<&Path>) -> Result<Value, String> {
        let saved = directory.map(read_saved).transpose()?.unwrap_or_default();
        let source = Source::current();
        let progress = self.progress();
        let latest = progress.latest.as_ref();
        let mut body = json!({
            "version": VERSION,
            "supported": source.is_ok(),
            "mode": saved.mode,
            "state": progress.phase,
            "message": progress.message,
            "available": latest.is_some_and(newer),
        });
        if let Err(reason) = source {
            body["message"] = json!(reason);
        }
        if let Some(release) = latest {
            body["latest"] = json!(release.version.to_string());
            if release.notes.starts_with("https://") {
                body["notes"] = json!(release.notes);
            }
        }
        if let Some(at) = progress.checked {
            body["checkedAt"] = json!(at);
        }
        if let Some(last) = saved.last {
            body["last"] = json!(last);
        }
        Ok(body)
    }
}

impl Service {
    fn project(&self) -> (&Path, &Path) {
        (&self.path, &self.directory)
    }

    /// Open everything a server needs without starting work. An updater runs
    /// this from the new executable against a copy. Keep the command stable.
    pub fn preflight(&self) -> Result<Value, String> {
        self.state()?;
        self.auth()?.initialized()?;
        for ws in &self.config()?.workspaces {
            self.execute(Action::Chat {
                workspace: ws.id.clone(),
                request: Box::new(super::chat::Request::List {}),
            })?;
        }
        Ok(json!({"ready":true,"version":VERSION}))
    }

    /// Operate on the running server that owns this service.
    pub fn update(&self, request: Request) -> Result<Value, String> {
        let updates = &self.updates;
        match request {
            Request::Status {} => {}
            Request::Check {} => {
                updates.check(&Source::current()?)?;
            }
            Request::Mode { mode } => {
                edit_saved(&self.directory, |saved| saved.mode = mode)?;
                updates.wake.notify_one();
            }
            Request::Install {} => {
                let release = updates.check(&Source::current()?)?;
                if newer(&release) {
                    // A new attempt replaces the previous failure report.
                    edit_saved(&self.directory, |saved| {
                        saved.last = saved.last.take().filter(|last| last.ok);
                    })?;
                    let mut progress = updates.progress();
                    if !matches!(progress.phase, Phase::Waiting | Phase::Restarting) {
                        progress.phase = Phase::Downloading;
                        progress.message = format!("Downloading Factory {}.", release.version);
                    }
                    drop(progress);
                    updates.requested.store(true, Ordering::Relaxed);
                    updates.wake.notify_one();
                }
            }
        }
        updates.status(Some(&self.directory))
    }

    /// Call after the server owns its port, accounts and project lock.
    pub fn confirm_update(&self) -> Result<(), String> {
        let Some(trial) = read_saved(&self.directory)?
            .trial
            .filter(|trial| trial.to == VERSION)
        else {
            return Ok(());
        };
        eprintln!("Updated Factory from {} to {}.", trial.from, trial.to);
        edit_saved(&self.directory, |saved| {
            saved.trial = None;
            saved.last = Some(Outcome {
                from: trial.from,
                to: trial.to,
                at: now(),
                ok: true,
                error: None,
            });
        })
    }
}

/// Run a request from the CLI or MCP. The server for this project must do the
/// work if it is running. Otherwise this process can replace the executable.
pub fn request(config: &Path, request: Request) -> Result<Value, String> {
    let Ok(config) = config.canonicalize() else {
        return offline(None, request);
    };
    match listener_ipc::forward(&config, &json!({ "update": request })) {
        Err(error) if error == listener_ipc::UNAVAILABLE => {
            // Do not open the project. An update may be what makes it readable.
            let directory = super::data_directory(&config)?;
            if matches!(request, Request::Mode { .. }) {
                private_dir(&directory)?;
            }
            let project = directory.is_dir().then_some((&*config, &*directory));
            offline(project, request)
        }
        result => result,
    }
}

fn offline(project: Option<(&Path, &Path)>, request: Request) -> Result<Value, String> {
    let updates = Updater::default();
    let directory = project.map(|(_, directory)| directory);
    match request {
        Request::Status {} => {}
        Request::Check {} => {
            updates.check(&Source::current()?)?;
        }
        Request::Mode { mode } => edit_saved(
            directory.ok_or("Run this command in a Factory project.")?,
            |saved| saved.mode = mode,
        )?,
        Request::Install {} => {
            let source = Source::current()?;
            let release = updates.check(&source)?;
            if newer(&release) {
                let staged = stage(&source, &release, project, &updates.closing)
                    .map_err(Failure::message)?;
                commit(staged, project)?;
                let mut body = updates.status(directory)?;
                body["installed"] = json!(release.version.to_string());
                return Ok(body);
            }
        }
    }
    updates.status(directory)
}

/// Work has stopped and the new executable is in place.
pub struct Ready {
    _gate: OwnedRwLockWriteGuard<()>,
    _lock: File,
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| "The update was interrupted.".into())
}

/// Wait until nothing is running in this process. Prefer a natural gap, then
/// hold new work back. Never interrupt a task or a Board listener.
async fn quiet(app: &Service, mut forced: bool) -> Result<OwnedRwLockWriteGuard<()>, String> {
    let updates = &app.updates;
    let deadline = Instant::now() + PATIENCE;
    while !forced {
        if read_saved(&app.directory)?.mode != Mode::Auto {
            return Err("Automatic updates were turned off.".into());
        }
        if app.listeners.active() {
            updates.report(Phase::Waiting, LISTENING);
        } else if let Ok(gate) = updates.gate.clone().try_write_owned() {
            return Ok(gate);
        } else if Instant::now() >= deadline {
            break;
        } else {
            updates.report(Phase::Waiting, "Waiting for running tasks to finish.");
        }
        tokio::select! {
            _ = sleep(IDLE_POLL) => {}
            _ = updates.wake.notified() => {}
        }
        forced = updates.requested.swap(false, Ordering::Relaxed);
    }
    if app.listeners.active() {
        return Err(LISTENING.into());
    }
    updates.report(
        Phase::Waiting,
        "Waiting for running tasks to finish. New tasks stay queued.",
    );
    let gate = timeout(DRAIN, updates.gate.clone().write_owned())
        .await
        .map_err(|_| "Tasks were still running after 30 minutes. Factory resumed its queue.")?;
    if app.listeners.active() {
        return Err(LISTENING.into());
    }
    Ok(gate)
}

async fn install(
    app: &Arc<Service>,
    source: &Source,
    release: Release,
    forced: bool,
) -> Result<Ready, Failure> {
    let version = release.version.to_string();
    app.updates.report(
        Phase::Downloading,
        format!("Downloading Factory {version}."),
    );
    let (service, source) = (app.clone(), source.clone());
    let staged = blocking(move || {
        stage(
            &source,
            &release,
            Some(service.project()),
            &service.updates.closing,
        )
    })
    .await??;
    let gate = quiet(app, forced).await?;
    app.updates
        .report(Phase::Restarting, format!("Starting Factory {version}."));
    let service = app.clone();
    let lock = blocking(move || commit(staged, Some(service.project()))).await??;
    Ok(Ready {
        _gate: gate,
        _lock: lock,
    })
}

/// Check periodically. Resolves only when the server must restart.
pub async fn watch(app: Arc<Service>) -> Ready {
    let updates = &app.updates;
    let Ok(source) = Source::current() else {
        // Source builds never contact the release server.
        return std::future::pending().await;
    };
    let mut pause = FIRST_CHECK;
    loop {
        tokio::select! {
            _ = sleep(pause) => {}
            _ = updates.wake.notified() => {}
        }
        // Spread checks from servers that started together.
        pause = INTERVAL + Duration::from_secs(rand::random::<u64>() % 1800);
        let forced = updates.requested.swap(false, Ordering::Relaxed);
        let saved = match read_saved(&app.directory) {
            Ok(saved) => saved,
            Err(error) => {
                updates.report(Phase::Failed, error);
                continue;
            }
        };
        if saved.mode == Mode::Off && !forced {
            updates.report(Phase::Idle, "");
            continue;
        }
        let (service, remote) = (app.clone(), source.clone());
        let release = match blocking(move || service.updates.check(&remote))
            .await
            .and_then(|release| release)
        {
            Ok(release) => release,
            Err(error) => {
                updates.report(Phase::Failed, error);
                continue;
            }
        };
        let version = release.version.to_string();
        let wanted =
            forced || (saved.mode == Mode::Auto && saved.skipped.as_ref() != Some(&version));
        if !newer(&release) || !wanted {
            updates.report(Phase::Idle, "");
            continue;
        }
        match install(&app, &source, release, forced).await {
            Ok(ready) => return ready,
            Err(failure) => {
                if matches!(failure, Failure::Skip(_)) {
                    let _ = edit_saved(&app.directory, |saved| saved.skipped = Some(version));
                }
                updates.requested.store(false, Ordering::Relaxed);
                let error = failure.message();
                eprintln!("Factory was not updated. {error}");
                updates.report(Phase::Failed, error);
            }
        }
    }
}

/// The command line a replacement server needs. Use the bound port, since the
/// original command may have asked for any free one.
#[derive(Clone, Copy)]
pub struct Launch {
    pub port: u16,
    pub workers: u8,
    pub local_no_auth: bool,
}

/// Replace this process. Returns only when the executable cannot start.
pub fn relaunch(config: &Path, launch: Launch) -> String {
    let mut command = match executable() {
        Ok(exe) => Command::new(exe),
        Err(error) => return error,
    };
    command.arg("--config").arg(config).args([
        "serve",
        "--port",
        &launch.port.to_string(),
        "--workers",
        &launch.workers.to_string(),
    ]);
    if launch.local_no_auth {
        command.arg("--local-no-auth");
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Same process ID, terminal and environment. Files close on exec.
        format!("Could not restart Factory: {}", command.exec())
    }
    #[cfg(not(unix))]
    "Restart Factory to finish the update.".into()
}

fn directory(config: &Path) -> Result<PathBuf, String> {
    super::data_directory(&config.canonicalize().map_err(err)?)
}

/// Call before opening a project to serve it. A trial that already started and
/// never confirmed means the new version crashed.
pub fn begin(config: &Path) -> Result<(), String> {
    let Ok(directory) = directory(config) else {
        return Ok(());
    };
    let Ok(Saved {
        trial: Some(trial), ..
    }) = read_saved(&directory)
    else {
        return Ok(());
    };
    if trial.to == VERSION && trial.started {
        return Err("The new version stopped before it was ready.".into());
    }
    edit_saved(&directory, |saved| {
        saved.trial = (trial.to == VERSION).then_some(Trial {
            started: true,
            ..trial
        })
    })
}

/// Return to the previous executable if a new one could not start the server.
/// The databases stay as they are. Migrations must remain readable by the
/// previous release, since older CLI and MCP processes also share them.
pub fn recover(config: &Path, launch: Launch, error: String) -> String {
    let restore = || -> Result<(), String> {
        let directory = directory(config)?;
        let Some(trial) = read_saved(&directory)?
            .trial
            .filter(|trial| trial.to == VERSION)
        else {
            return Err(String::new());
        };
        let exe = executable()?;
        let old = previous(&exe);
        if version_of(&old).as_ref() != Some(&trial.from) {
            return Err(format!("Reinstall Factory {} to go back.", trial.from));
        }
        install_copy(&old, &exe)?;
        edit_saved(&directory, |saved| {
            saved.trial = None;
            saved.skipped = Some(trial.to.clone());
            saved.last = Some(Outcome {
                from: trial.from.clone(),
                to: trial.to.clone(),
                at: now(),
                ok: false,
                error: Some(error.clone()),
            });
        })?;
        eprintln!(
            "Factory {} could not start. {error} Returning to {}.",
            trial.to, trial.from
        );
        Err(relaunch(config, launch))
    };
    match restore() {
        Err(detail) if !detail.is_empty() => format!("{error} {detail}"),
        _ => error,
    }
}

#[cfg(all(test, unix))]
mod tests;
