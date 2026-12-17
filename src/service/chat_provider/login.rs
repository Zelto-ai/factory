//! Owner-initiated native browser login. Credentials, callbacks and any fallback
//! codes belong to the installed CLI. Factory never captures its output.
use super::{Host, Stdio, Value, json};
use crate::service::cli_install::Cli;
use std::{
    process::Child,
    thread,
    time::{Duration, Instant},
};

const FAILED: &str = "Could not start browser sign-in. Run the provider login in a terminal on the Factory host, then refresh.";
const LIMIT: Duration = Duration::from_secs(300);

pub(crate) fn start(client: Cli) -> Result<Value, String> {
    launch(&Host::current(), client, Duration::from_millis(500))
}

fn launch(host: &Host, client: Cli, startup_grace: Duration) -> Result<Value, String> {
    let program = match client {
        Cli::Codex => "codex",
        Cli::Claude if host.claude => "claude",
        Cli::Claude => {
            return Err(
                "Start Factory with FACTORY_CLAUDE=1 on your personal machine first.".into(),
            );
        }
    };
    let home = host.home.as_deref().ok_or(FAILED)?;
    // Avoid workspace settings and keep one browser flow per client/OS user,
    // including across multiple Factory processes on this computer.
    let dir = home.join(".config/zelto-factory/login");
    crate::service::grants::ensure_private_dir(&dir)?;
    let lock = std::fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{program}.lock")))
        .map_err(|_| FAILED)?;
    lock.try_lock().map_err(
        |_| "Sign-in already started. Check the host browser or retry in a few minutes.",
    )?;
    let mut cmd = host.command(program, &dir).map_err(|_| FAILED)?.into_std();
    match client {
        Cli::Codex => {
            cmd.args(["login", "-c", r#"forced_login_method="chatgpt""#]);
        }
        Cli::Claude => {
            cmd.env("CLAUDE_CODE_SAFE_MODE", "1")
                .args(["auth", "login", "--claudeai"]);
        }
    }
    // Linux browser helpers need desktop session coordinates. Never inherit
    // BROWSER, user-specified commands, API keys or environment credentials.
    #[cfg(target_os = "linux")]
    for name in [
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "XAUTHORITY",
    ] {
        if let Some(v) = std::env::var_os(name) {
            cmd.env(name, v);
        }
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| FAILED)?;
    // Catch missing helpers and unsupported CLI versions without holding the
    // API request open while the owner completes the browser flow.
    let startup = Instant::now() + startup_grace;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < startup => thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                thread::spawn(move || {
                    let _lock = lock;
                    reap(child);
                });
                break;
            }
            _ => return Err(FAILED.into()),
        }
    }
    Ok(json!({"client":program,"started":true}))
}

fn reap(mut child: Child) {
    let deadline = Instant::now() + LIMIT;
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => thread::sleep(Duration::from_millis(250)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::tests::fake;
    use super::*;

    #[test]
    fn login_is_fixed_subscription_only_and_never_echoes_cli_output() {
        // CI may take longer than the interactive API's startup window to
        // launch an unsigned fixture. Wait for its exit before asserting.
        let launch = |host: &Host, client| launch(host, client, Duration::from_secs(15));
        let root = tempfile::tempdir().unwrap();
        let host = fake(
            root.path(),
            "codex",
            r#"
test "$*" = 'login -c forced_login_method="chatgpt"'
test -z "${OPENAI_API_KEY:-}${BROWSER:-}${CODEX_API_KEY:-}"
echo 'private login link' >&2
echo 'sensitive code'
"#,
        );
        assert_eq!(
            launch(&host, Cli::Codex).unwrap(),
            json!({"client":"codex","started":true})
        );
        // First sign-in must leave the permission store usable for grants.
        crate::service::grants::ensure_private_dir(
            &root.path().join(".config/zelto-factory/project"),
        )
        .unwrap();
        let mut host = fake(
            root.path(),
            "claude",
            r#"
test "$*" = 'auth login --claudeai'
test "${CLAUDE_CODE_SAFE_MODE:-}" = 1
test -z "${ANTHROPIC_API_KEY:-}${ANTHROPIC_AUTH_TOKEN:-}"
echo 'private login link'
"#,
        );
        assert!(
            launch(&host, Cli::Claude)
                .unwrap_err()
                .contains("FACTORY_CLAUDE=1")
        );
        host.claude = true;
        assert_eq!(
            launch(&host, Cli::Claude).unwrap(),
            json!({"client":"claude","started":true})
        );
        let failure = tempfile::tempdir().unwrap();
        let host = fake(failure.path(), "codex", "echo private >&2; exit 1");
        assert_eq!(launch(&host, Cli::Codex).unwrap_err(), FAILED);
    }
}
