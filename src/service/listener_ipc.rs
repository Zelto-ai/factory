//! Forward Board listener and update commands to the server that owns them.
//! This is a local operator interface, like directly running the Factory CLI.
//! It never exposes a general command dispatcher or accepts credentials.
use super::{Service, listener::Request, update};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::Path, sync::Arc};

type Reply = Result<Value, String>;

/// No server answers for this project.
pub(super) const UNAVAILABLE: &str =
    "Start factory serve for this project under the same user account.";

#[derive(Deserialize)]
#[serde(untagged)]
enum Call {
    Update { update: update::Request },
    Listener(Request),
}

impl Service {
    pub fn forward_listener(&self, request: &Request) -> Reply {
        forward(&self.path, request)
    }
}

#[cfg(unix)]
pub use unix::{Guard, forward, serve};

#[cfg(unix)]
mod unix {
    use super::*;
    use serde::de::DeserializeOwned;
    use sha2::{Digest, Sha256};
    use std::{
        fs::{self, File},
        io,
        os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt},
        path::PathBuf,
        time::Duration,
    };
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{UnixListener, UnixStream},
        task::{JoinHandle, JoinSet},
        time::timeout,
    };

    const UNSAFE: &str = "Factory could not verify its private listener socket directory.";
    const INVALID: &str = "Invalid Board listener message.";
    const TIMED_OUT: &str = "Board listener timed out. Check status before retrying.";
    const LIMIT: usize = 256 * 1024;
    const IO_TIMEOUT: Duration = Duration::from_secs(2);

    fn uid() -> u32 {
        unsafe extern "C" {
            fn geteuid() -> u32;
        }
        // SAFETY: geteuid has no arguments or failure cases on macOS and Linux.
        unsafe { geteuid() }
    }

    fn endpoint(config: &Path, create: bool) -> Result<PathBuf, String> {
        let path = config
            .canonicalize()
            .map_err(|_| "Cannot locate the Factory project.")?;
        // Avoid long HOME/TMPDIR paths on macOS (sun_path is only 104 bytes).
        let dir = PathBuf::from(format!("/tmp/zelto-factory-{}", uid()));
        if create
            && let Err(e) = fs::DirBuilder::new().mode(0o700).create(&dir)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(UNSAFE.into());
        }
        let meta = dir.symlink_metadata().map_err(|_| UNAVAILABLE)?;
        if !meta.is_dir() || meta.uid() != uid() || meta.mode() & 0o077 != 0 {
            return Err(UNSAFE.into());
        }
        let digest = Sha256::digest(path.as_os_str().as_encoded_bytes());
        Ok(dir.join(format!("board-{}.sock", hex::encode(&digest[..20]))))
    }

    fn socket_meta(path: &Path) -> Result<Option<fs::Metadata>, String> {
        match path.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Ok(m) if m.file_type().is_socket() && m.uid() == uid() => Ok(Some(m)),
            _ => Err(UNSAFE.into()),
        }
    }

    // The lock is held until after the socket is unlinked. Its empty file
    // stays in place so a contender cannot lock a different inode.
    struct Endpoint {
        path: PathBuf,
        inode: (u64, u64),
        _lock: File,
    }
    impl Drop for Endpoint {
        fn drop(&mut self) {
            if let Ok(Some(meta)) = socket_meta(&self.path)
                && (meta.dev(), meta.ino()) == self.inode
            {
                let _ = fs::remove_file(&self.path);
            }
        }
    }
    impl Endpoint {
        fn bind(path: PathBuf) -> Result<(Self, UnixListener), String> {
            let lock_path = path.with_extension("lock");
            if lock_path.symlink_metadata().is_ok_and(|m| !m.is_file()) {
                return Err(UNSAFE.into());
            }
            let lock = File::options()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .mode(0o600)
                .open(&lock_path)
                .map_err(|_| UNSAFE)?;
            let meta = lock.metadata().map_err(|_| UNSAFE)?;
            if !meta.is_file() || meta.uid() != uid() || meta.mode() & 0o077 != 0 {
                return Err(UNSAFE.into());
            }
            lock.try_lock().map_err(
                |_| "Another Factory server already owns this project's Board listener.",
            )?;
            let named = lock_path.symlink_metadata().map_err(|_| UNSAFE)?;
            if !named.is_file() || (named.dev(), named.ino()) != (meta.dev(), meta.ino()) {
                return Err(UNSAFE.into());
            }
            if socket_meta(&path)?.is_some() {
                // A compliant live server must still hold the lock.
                fs::remove_file(&path).map_err(|_| UNSAFE)?;
            }
            let socket = UnixListener::bind(&path)
                .map_err(|_| "Cannot open the local Board listener socket.")?;
            let meta = socket_meta(&path)?.ok_or(UNSAFE)?;
            let bound = Self {
                path,
                inode: (meta.dev(), meta.ino()),
                _lock: lock,
            };
            fs::set_permissions(&bound.path, fs::Permissions::from_mode(0o600))
                .map_err(|_| UNSAFE)?;
            Ok((bound, socket))
        }
    }

    async fn send(stream: &mut UnixStream, value: &impl Serialize) -> Result<(), String> {
        let bytes = serde_json::to_vec(value).map_err(|_| INVALID)?;
        if bytes.len() > LIMIT {
            return Err(INVALID.into());
        }
        stream
            .write_u32(bytes.len() as u32)
            .await
            .map_err(|_| UNAVAILABLE)?;
        stream
            .write_all(&bytes)
            .await
            .map_err(|_| UNAVAILABLE.into())
    }

    async fn receive<T: DeserializeOwned>(stream: &mut UnixStream) -> Result<T, String> {
        let size = stream.read_u32().await.map_err(|_| INVALID)? as usize;
        if !(1..=LIMIT).contains(&size) {
            return Err(INVALID.into());
        }
        let mut bytes = vec![0u8; size];
        stream.read_exact(&mut bytes).await.map_err(|_| INVALID)?;
        serde_json::from_slice(&bytes).map_err(|_| INVALID.into())
    }

    fn check_peer(stream: &UnixStream) -> Result<(), String> {
        if stream.peer_cred().is_ok_and(|cred| cred.uid() == uid()) {
            Ok(())
        } else {
            Err(UNSAFE.into())
        }
    }

    async fn handle(mut stream: UnixStream, app: Arc<Service>) {
        if check_peer(&stream).is_err() {
            return;
        }
        let reply = match timeout(IO_TIMEOUT, receive::<Call>(&mut stream)).await {
            Ok(Ok(request)) => tokio::task::spawn_blocking(move || match request {
                Call::Update { update } => app.update(update),
                Call::Listener(request) => app.listener(request),
            })
            .await
            .unwrap_or_else(|_| Err("Listener request interrupted.".into())),
            Ok(Err(error)) => Err(error),
            Err(_) => Err(TIMED_OUT.into()),
        };
        let _ = timeout(IO_TIMEOUT, send(&mut stream, &reply)).await;
    }

    pub struct Guard {
        task: JoinHandle<()>,
        _endpoint: Endpoint,
    }
    impl Drop for Guard {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    /// Call inside the server runtime and keep the guard until shutdown.
    pub fn serve(app: Arc<Service>) -> Result<Guard, String> {
        let (bound, socket) = Endpoint::bind(endpoint(&app.path, true)?)?;
        let task = tokio::spawn(async move {
            let mut jobs = JoinSet::new();
            loop {
                while jobs.try_join_next().is_some() {}
                if jobs.len() >= 8 {
                    jobs.join_next().await;
                }
                match socket.accept().await {
                    Ok((stream, _)) => {
                        jobs.spawn(handle(stream, app.clone()));
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
                }
            }
        });
        Ok(Guard {
            task,
            _endpoint: bound,
        })
    }

    async fn exchange(path: &Path, request: &impl Serialize) -> Reply {
        let mut stream = UnixStream::connect(path).await.map_err(|_| UNAVAILABLE)?;
        check_peer(&stream)?;
        send(&mut stream, request).await?;
        receive::<Reply>(&mut stream).await?
    }

    /// The synchronous service API can itself be called inside a Tokio
    /// runtime. A short-lived thread bounds connect, write and read together.
    pub fn forward(config: &Path, request: &(impl Serialize + Sync)) -> Reply {
        let path = endpoint(config, false)?;
        let meta = socket_meta(&path)?.ok_or(UNAVAILABLE)?;
        if meta.mode() & 0o077 != 0 {
            return Err(UNSAFE.into());
        }
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .name("factory-listener-client".into())
                .spawn_scoped(scope, || {
                    let rt = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(|_| UNAVAILABLE)?;
                    rt.block_on(async {
                        timeout(Duration::from_secs(12), exchange(&path, request))
                            .await
                            .map_err(|_| TIMED_OUT)?
                    })
                })
                .map_err(|_| UNAVAILABLE)?
                .join()
                .map_err(|_| UNAVAILABLE)?
        })
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::unix::fs::symlink;

        struct Fixture {
            _dir: tempfile::TempDir,
            app: Arc<Service>,
            path: PathBuf,
        }
        impl Fixture {
            fn new() -> Self {
                let dir = tempfile::tempdir().unwrap();
                let long = dir.path().join("project".repeat(20));
                fs::create_dir(&long).unwrap();
                let config = long.join("factory.yaml");
                fs::write(
                    &config,
                    "version: 1\nworkspaces: [{id: demo, name: Demo}]\n",
                )
                .unwrap();
                let app = Arc::new(Service::open(&config).unwrap());
                let path = endpoint(&config, true).unwrap();
                Self {
                    _dir: dir,
                    app,
                    path,
                }
            }
        }
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = fs::remove_file(&self.path);
                let _ = fs::remove_file(self.path.with_extension("lock"));
            }
        }

        fn status() -> Request {
            Request::Status {
                workspace: "demo".into(),
                board: "inbox".into(),
            }
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn canonical_project_owns_exactly_one_private_endpoint() {
            let f = Fixture::new();
            let link = f._dir.path().join("alias.yaml");
            symlink(&f.app.path, &link).unwrap();
            assert_eq!(endpoint(&link, false).unwrap(), f.path);
            assert!(f.path.as_os_str().len() < 104);
            assert!(forward(&link, &status()).is_err());
            let guard = serve(f.app.clone()).unwrap();
            assert!(serve(f.app.clone()).is_err());
            assert_eq!(fs::metadata(&f.path).unwrap().mode() & 0o777, 0o600);
            assert_eq!(
                fs::metadata(f.path.parent().unwrap()).unwrap().mode() & 0o777,
                0o700
            );
            assert_eq!(forward(&link, &status()).unwrap()["state"], "stopped");
            let other = Fixture::new();
            assert!(other.app.forward_listener(&status()).is_err());
            let stop = Request::Stop {
                workspace: "demo".into(),
                board: "inbox".into(),
            };
            assert_eq!(f.app.forward_listener(&stop).unwrap()["running"], false);
            let start:Request=serde_json::from_value(serde_json::json!({
                "operation":"start","workspace":"demo","board":"inbox","scope":"acme","remote":"General","channel":"issues"
            })).unwrap();
            // Invalid local input must be rejected before node or Vercel can run.
            assert!(forward(&link, &start).unwrap_err().contains("input board"));
            drop(guard);
            assert!(!f.path.exists());
            assert!(forward(&link, &status()).is_err());
        }

        #[tokio::test]
        async fn recovers_stale_socket_and_never_unlinks_a_replacement() {
            let f = Fixture::new();
            fs::write(&f.path, "unrelated").unwrap();
            assert!(serve(f.app.clone()).is_err());
            assert_eq!(fs::read_to_string(&f.path).unwrap(), "unrelated");
            fs::remove_file(&f.path).unwrap();
            drop(UnixListener::bind(&f.path).unwrap());
            let guard = serve(f.app.clone()).unwrap();
            assert_eq!(
                exchange(&f.path, &status()).await.unwrap()["state"],
                "stopped"
            );
            fs::remove_file(&f.path).unwrap();
            let _replacement = UnixListener::bind(&f.path).unwrap();
            drop(guard);
            assert!(socket_meta(&f.path).unwrap().is_some());
        }

        #[tokio::test]
        async fn rejects_oversized_unknown_and_stalled_frames() {
            let f = Fixture::new();
            let _guard = serve(f.app.clone()).unwrap();
            let mut big = UnixStream::connect(&f.path).await.unwrap();
            big.write_u32(LIMIT as u32 + 1).await.unwrap();
            assert_eq!(
                receive::<Reply>(&mut big).await.unwrap().unwrap_err(),
                INVALID
            );
            let mut other = UnixStream::connect(&f.path).await.unwrap();
            send(
                &mut other,
                &serde_json::json!({"operation":"run","token":"never echo this"}),
            )
            .await
            .unwrap();
            assert_eq!(
                receive::<Reply>(&mut other).await.unwrap().unwrap_err(),
                INVALID
            );
            let mut stalled = UnixStream::connect(&f.path).await.unwrap();
            stalled.write_u32(30).await.unwrap();
            assert!(exchange(&f.path, &status()).await.is_ok());
            let reply = timeout(Duration::from_secs(5), receive::<Reply>(&mut stalled))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(reply.unwrap_err(), TIMED_OUT);
        }
    }
}

#[cfg(not(unix))]
pub struct Guard;
#[cfg(not(unix))]
pub fn serve(_: Arc<Service>) -> Result<Guard, String> {
    Ok(Guard)
}
#[cfg(not(unix))]
pub fn forward(_: &Path, _: &(impl Serialize + Sync)) -> Reply {
    Err(
        "Listener forwarding requires a Unix host. Use the running server's authenticated API."
            .into(),
    )
}
