//! Explicit owner action. Discovery never downloads anything. Pins are the
//! dist.integrity values for the vendors' platform packages on registry.npmjs.org.
use base64::{Engine, engine::general_purpose::STANDARD};
use flate2::read::GzDecoder;
use serde_json::{Value, json};
use sha2::{Digest, Sha512};
use std::{
    env,
    ffi::OsStr,
    fs,
    io::{self, Read, Seek, Write},
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Clone, Copy, Debug, serde::Deserialize, schemars::JsonSchema, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Cli {
    Codex,
    Claude,
}

struct Package {
    url: String,
    integrity: String,
    binary: String,
}

const UNSUPPORTED: &str =
    "Automatic installation is available on macOS and Linux for x64 and arm64.";
const WRITE: &str = "Check free disk space and permissions under ~/.local and try again.";
const CONFLICT: &str =
    "A file already exists at the CLI destination in ~/.local/bin. Check it before retrying.";
const DOWNLOAD: &str =
    "Could not download the CLI. Check access to registry.npmjs.org and try again.";

fn executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    path.is_file()
}

// Keep the operator's PATH precedence. Only the two supported CLIs may
// fall back to ~/.local/bin, even in a running server with a minimal PATH.
pub(super) fn find(program: &str, path: &OsStr, home: Option<&Path>) -> Option<PathBuf> {
    let local = home
        .filter(|p| p.is_absolute() && matches!(program, "codex" | "claude"))
        .map(|p| p.join(".local/bin"));
    env::split_paths(path)
        .filter(|p| p.is_absolute())
        .chain(local)
        .map(|p| p.join(format!("{program}{}", env::consts::EXE_SUFFIX)))
        .find(|p| executable(p))
}

impl Cli {
    fn name(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
        }
    }

    fn package(self) -> Result<Package, String> {
        let (platform, target, codex, claude) = match env!("FACTORY_TARGET") {
            "aarch64-apple-darwin" => (
                "darwin-arm64",
                "aarch64-apple-darwin",
                "fkt62/+9me24/hk4qhAR/1TZa32xDOIjk9G3kG2F1ylcopsKMnvGlKELkLk3iSJL8XAkQ/M7hZYGEvQdwAbNPA==",
                "y5SNU2NyjJZ3Qsmy9wlaxRe2QC0j1EsEM9KZnzMeCSehVSzCDb0tP1c9LOW1gJ1hhkzPDnnTQWSAXkq10ut/pg==",
            ),
            "x86_64-apple-darwin" => (
                "darwin-x64",
                "x86_64-apple-darwin",
                "xlseFadMM06qv7w1YBlbgQY0Db7IFs4s6Eec7YKldioj9XiIk09nyhBIHatBVtk3nYWKzaU16e/emtLwniwQlw==",
                "84VyzRXCuqWOJc4DLc6m9fD8XTWx4jtY0YHA+3ni/fXqLg0KwNB4FtSWTtG2v8wCK3Yx5WoUnSyqawaQyAgY9g==",
            ),
            "aarch64-unknown-linux-gnu" | "aarch64-unknown-linux-musl" => (
                "linux-arm64",
                "aarch64-unknown-linux-musl",
                "R9GrySDMC4AgfeBUp+bMJMOfxUVwXbIQukNxUbMmnM2g5A/+PxcirrrprxXmSSeWXPWET3m4DHSddtVyJMlnyw==",
                if cfg!(target_env = "musl") {
                    "VpilL1Xw31Qhr4LjbvZHbF9dEPTnD2wiLN6QgKhH8F+dnMYefv3kJ6Lhh896kdm9d6YdMCGDIieWollh63y6JA=="
                } else {
                    "iQs5/P0ZcPgI3pkT8wN3m1eQFGrIO9YotOAGJic7Zsx5YNJzMxi2oBroNsj1SJgcY7f2nyQeDj5T/qaYw+lYcA=="
                },
            ),
            "x86_64-unknown-linux-gnu" | "x86_64-unknown-linux-musl" => (
                "linux-x64",
                "x86_64-unknown-linux-musl",
                "Mc+UOWLJuphmX1b19+VbfEF1nGslYIhrI5Rpn69LRFDmadZiC3GyfcV76y7VbT/7mh8/Kvkz9RRvtkceho5VGQ==",
                if cfg!(target_env = "musl") {
                    "MifTTcPNn1HhQCB/syJtJzXbHc9fgZi8wuFSjMHTe/SSHynT7BhYCJ1O2kmku8bAqSUbWQAmb1h+TkDgps4Gkw=="
                } else {
                    "Q6rFxBhRL4snF1iEsAVkDXGYQbSEDjgkbDmmtCBhFHYt1N3v0k7AB0R6MZFbqkUBvRclX5RD9lDNfYMqrPrM8w=="
                },
            ),
            _ => return Err(UNSUPPORTED.into()),
        };
        let musl = if cfg!(target_env = "musl") {
            "-musl"
        } else {
            ""
        };
        Ok(match self {
            Self::Codex => Package {
                url: format!(
                    "https://registry.npmjs.org/@openai/codex/-/codex-0.177.1-{platform}.tgz"
                ),
                binary: format!("package/vendor/{target}/bin/codex"),
                integrity: codex.into(),
            },
            Self::Claude => Package {
                url: format!(
                    "https://registry.npmjs.org/@anthropic-ai/claude-code-{platform}{musl}/-/claude-code-{platform}{musl}-2.1.346.tgz"
                ),
                binary: "package/claude".into(),
                integrity: claude.into(),
            },
        })
    }

    pub(super) fn installed(self) -> bool {
        find(
            self.name(),
            &env::var_os("PATH").unwrap_or_default(),
            env::var_os("HOME").as_deref().map(Path::new),
        )
        .is_some()
    }

    pub fn install(self) -> Result<Value, String> {
        let home = env::var_os("HOME").map(PathBuf::from);
        self.ensure(
            &env::var_os("PATH").unwrap_or_default(),
            home.as_deref(),
            |url| {
                super::update::fetch(url, Duration::from_secs(240)).map_err(|_| DOWNLOAD.to_owned())
            },
        )
    }

    fn ensure<R: Read>(
        self,
        path: &OsStr,
        home: Option<&Path>,
        fetch: impl FnOnce(&str) -> Result<R, String>,
    ) -> Result<Value, String> {
        let name = self.name();
        let report = |path: &Path, installed: bool| json!({"client": name, "path": path, "installed": installed});
        if let Some(existing) = find(name, path, home) {
            return Ok(report(&existing, false));
        }
        let package = self.package()?;
        let home = home
            .filter(|p| p.is_absolute())
            .ok_or("Set HOME to an absolute path on the Factory host.")?;
        let dir = home.join(".local/share/zelto-factory");
        let bin = home.join(".local/bin");
        let dest = bin.join(name);
        fs::create_dir_all(&dir)
            .and_then(|_| fs::create_dir_all(&bin))
            .map_err(|_| WRITE)?;
        let lock = fs::File::options()
            .create(true)
            .append(true)
            .open(dir.join(format!("{name}.lock")))
            .map_err(|_| WRITE)?;
        lock.try_lock()
            .map_err(|_| "This CLI is already being installed. Refresh providers shortly.")?;
        if let Some(existing) = find(name, path, Some(home)) {
            return Ok(report(&existing, false));
        }
        if dest.is_symlink() || dest.exists() {
            return Err(CONFLICT.into());
        }
        let result = fetch(&package.url).and_then(|body| package.publish(body, &dir, &dest));
        // Release immediately on failure too, even if a concurrent worker
        // briefly inherited the descriptor between fork and exec.
        let _ = lock.unlock();
        result?;
        Ok(report(&dest, true))
    }
}

impl Package {
    fn publish(&self, body: impl Read, dir: &Path, dest: &Path) -> Result<(), String> {
        // Verify the entire archive before decoding it. Keep companion binaries
        // beside Codex. Never run npm, a shell, or package lifecycle scripts.
        const MAX: u64 = 256 * 1024 * 1024;
        let mut file = tempfile::tempfile_in(dir).map_err(|_| WRITE)?;
        let mut body = body.take(MAX + 1);
        let mut hash = Sha512::new();
        let mut buffer = vec![0; 64 * 1024];
        loop {
            let n = body.read(&mut buffer).map_err(|_| DOWNLOAD)?;
            if n == 0 {
                break;
            }
            hash.update(&buffer[..n]);
            file.write_all(&buffer[..n]).map_err(|_| WRITE)?;
        }
        if body.limit() == 0 || STANDARD.encode(hash.finalize()) != self.integrity {
            return Err("CLI download failed its integrity check. Nothing was installed.".into());
        }
        file.rewind().map_err(|_| WRITE)?;
        let stage = tempfile::Builder::new()
            .prefix("cli-")
            .tempdir_in(dir)
            .map_err(|_| WRITE)?;
        tar::Archive::new(GzDecoder::new(file))
            .unpack(stage.path())
            .map_err(|_| WRITE)?;
        let binary = stage.path().join(&self.binary);
        if !executable(&binary) {
            return Err("The package is missing its executable.".into());
        }
        // symlink creates the public entry atomically and never replaces a file.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(binary, dest).map_err(|e| {
                if e.kind() == io::ErrorKind::AlreadyExists {
                    CONFLICT
                } else {
                    WRITE
                }
            })?;
            let _ = stage.keep();
            Ok(())
        }
        #[cfg(not(unix))]
        Err(UNSUPPORTED.into())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::os::unix::fs::symlink;

    #[test]
    fn only_verified_packages_publish_and_existing_files_survive() {
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("codex");
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        let mut header = tar::Header::new_gnu();
        let data = b"#!/bin/sh\nexit 0\n";
        header.set_mode(0o755);
        header.set_size(data.len() as u64);
        header.set_cksum();
        tar.append_data(&mut header, "package/bin/codex", &data[..])
            .unwrap();
        let bytes = tar.into_inner().unwrap().finish().unwrap();
        let package = Package {
            url: String::new(),
            binary: "package/bin/codex".into(),
            integrity: STANDARD.encode(Sha512::digest(&bytes)),
        };
        assert!(
            package
                .publish(&bytes[1..], tmp.path(), &dest)
                .unwrap_err()
                .contains("integrity")
        );
        assert!(!dest.exists());
        fs::write(&dest, "user file").unwrap();
        assert_eq!(
            package.publish(&bytes[..], tmp.path(), &dest).unwrap_err(),
            CONFLICT
        );
        assert_eq!(fs::read_to_string(&dest).unwrap(), "user file");
        fs::remove_file(&dest).unwrap();
        package.publish(&bytes[..], tmp.path(), &dest).unwrap();
        assert!(executable(&dest));
        assert_eq!(fs::read(&dest).unwrap(), data);
    }

    #[test]
    fn duplicate_requests_and_broken_links_do_not_download() {
        let tmp = tempfile::tempdir().unwrap();
        let home = Some(tmp.path());
        let path = OsStr::new("relative");
        let no_download = |_: &str| -> Result<io::Empty, String> { panic!("unexpected download") };
        for cli in [Cli::Claude, Cli::Codex] {
            let dest = tmp.path().join(".local/bin").join(cli.name());
            let failure = cli.ensure(path, home, |url| {
                assert!(url.starts_with("https://registry.npmjs.org/"));
                assert!(
                    cli.ensure(path, home, no_download)
                        .unwrap_err()
                        .contains("already being installed")
                );
                Ok(io::empty())
            });
            assert!(failure.unwrap_err().contains("integrity"));
            assert!(!dest.exists());
            symlink("missing", &dest).unwrap();
            assert_eq!(cli.ensure(path, home, no_download).unwrap_err(), CONFLICT);
            fs::remove_file(&dest).unwrap();
            symlink("/bin/sh", &dest).unwrap();
            let result = cli.ensure(path, home, no_download).unwrap();
            assert_eq!(
                result,
                json!({"client":cli.name(),"path":dest,"installed":false})
            );
            symlink("/bin/sh", tmp.path().join(cli.name())).unwrap();
            assert_eq!(
                find(cli.name(), tmp.path().as_os_str(), home).unwrap(),
                tmp.path().join(cli.name())
            );
        }
    }
}
