use crate::engine::{LIMIT, Sessions};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

pub fn load() -> Result<Sessions, Box<dyn std::error::Error>> {
    let Some(path) = std::env::var_os("FACTORY_SESSIONS") else {
        return Ok(Sessions::new());
    };
    let sessions: Sessions = serde_json::from_slice(&std::fs::read(path)?)?;
    for (name, argv) in &sessions {
        if name.trim().is_empty() || name == "manual" || argv.is_empty() || argv[0].is_empty() {
            return Err("Invalid session name or command. 'manual' is reserved.".into());
        }
    }
    Ok(sessions)
}

pub async fn invoke(argv: &[String], prompt: &str, input: &str) -> Result<String, String> {
    invoke_with(argv, prompt, input, None).await
}

pub async fn invoke_agent(
    argv: &[String],
    prompt: &str,
    input: &str,
    workspace: &str,
    agent: &crate::model::Agent,
) -> Result<String, String> {
    invoke_with(argv, prompt, input, Some((workspace, agent))).await
}

async fn invoke_with(
    argv: &[String],
    prompt: &str,
    input: &str,
    context: Option<(&str, &crate::model::Agent)>,
) -> Result<String, String> {
    let mut command = Command::new(argv.first().ok_or("Missing session command.")?);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("FACTORY_HOOK_") {
            command.env_remove(key);
        }
    }
    if let Some((workspace, agent)) = context {
        command
            .env("FACTORY_WORKSPACE", workspace)
            .env("FACTORY_AGENT", &agent.id)
            .env("FACTORY_MODEL", &agent.model)
            .env("FACTORY_REPO", &agent.repo)
            .env("FACTORY_ENVIRONMENT", &agent.environment);
    }
    let mut child = command
        .args(&argv[1..])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Cannot start session: {e}"))?;
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap().take((LIMIT + 1) as u64);
    let message = format!("{prompt}\n\n{input}\n");
    let exchange = async {
        let send = async move { stdin.write_all(message.as_bytes()).await };
        let receive = async {
            let mut bytes = Vec::new();
            stdout.read_to_end(&mut bytes).await?;
            if bytes.len() > LIMIT {
                return Err(std::io::Error::other("Session output exceeds 64 KiB."));
            }
            Ok(bytes)
        };
        let (_, bytes) = tokio::try_join!(send, receive)?;
        if !child.wait().await?.success() {
            return Err(std::io::Error::other("Session exited unsuccessfully."));
        }
        Ok(bytes)
    };
    let bytes = timeout(Duration::from_secs(120), exchange)
        .await
        .map_err(|_| "Session timed out.")?
        .map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|_| "Expected UTF-8 from session.".into())
}
