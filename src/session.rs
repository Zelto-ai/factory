use crate::{
    engine::{LIMIT, Sessions},
    model::Agent,
    runtime::Task,
};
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
        if name.trim().is_empty()
            || matches!(name.as_str(), "manual" | "unconfigured")
            || argv.is_empty()
            || argv[0].is_empty()
        {
            return Err(
                "Invalid session name or command. 'manual' and 'unconfigured' are reserved.".into(),
            );
        }
    }
    Ok(sessions)
}

pub async fn invoke(argv: &[String], prompt: &str, input: &str) -> Result<String, String> {
    invoke_with(argv, prompt, input, None).await
}

pub async fn invoke_agent(
    argv: &[String],
    input: &str,
    task: &Task,
    agent: &Agent,
) -> Result<String, String> {
    let instructions = format!("{}{}", agent.instructions, task.routing_prompt());
    invoke_with(argv, &instructions, input, Some((task, agent))).await
}

pub(crate) fn timeout_seconds() -> Result<u64, String> {
    match std::env::var("FACTORY_SESSION_TIMEOUT_SECS") {
        Ok(value) => value
            .parse::<u64>()
            .ok()
            .filter(|n| (1..=86400).contains(n))
            .ok_or_else(|| "FACTORY_SESSION_TIMEOUT_SECS must be between 1 and 86400.".into()),
        Err(std::env::VarError::NotPresent) => Ok(120),
        Err(_) => Err("Invalid session timeout.".into()),
    }
}

async fn provider_error(mut reader: impl tokio::io::AsyncRead + Unpin) -> std::io::Result<String> {
    // Drain stderr so chatty commands can finish. Expose only an explicit,
    // short first-line diagnostic from an operator-owned adapter.
    let mut buffer = [0u8; 4096];
    let mut prefix = Vec::new();
    loop {
        let n = reader.read(&mut buffer).await?;
        if n == 0 {
            break;
        }
        let take = n.min(1024 - prefix.len());
        prefix.extend_from_slice(&buffer[..take]);
    }
    let text = std::str::from_utf8(&prefix)
        .ok()
        .and_then(|s| s.lines().next())
        .and_then(|line| line.strip_prefix("FACTORY_ERROR: "))
        .filter(|line| {
            line.len() <= 500 && !line.trim().is_empty() && !line.chars().any(char::is_control)
        })
        .unwrap_or("Session exited unsuccessfully.");
    Ok(text.into())
}

async fn invoke_with(
    argv: &[String],
    prompt: &str,
    input: &str,
    context: Option<(&Task, &Agent)>,
) -> Result<String, String> {
    let mut command = Command::new(argv.first().ok_or("Missing session command.")?);
    command
        .env_remove("FACTORY_PASSWORD")
        .env_remove("OPENROUTER_API_KEY")
        .env_remove("FACTORY_EMAIL");
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("FACTORY_HOOK_") {
            command.env_remove(key);
        }
    }
    let seconds = if context.is_some() {
        timeout_seconds()?
    } else {
        120
    };
    if let Some((task, agent)) = context {
        command
            .env("FACTORY_WORKSPACE", &task.workspace)
            .env("FACTORY_ATTEMPT", task.attempt.to_string())
            .env("FACTORY_TASK_ID", &task.id)
            .env("FACTORY_SESSION_TIMEOUT_SECS", seconds.to_string())
            .env("FACTORY_AGENT", &agent.id)
            .env("FACTORY_MODEL", &agent.model)
            .env("FACTORY_REPO", &agent.repo)
            .env("FACTORY_ENVIRONMENT", &agent.environment);
    }
    let mut child = command
        .args(&argv[1..])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Cannot start session: {e}"))?;
    let stderr = child.stderr.take().unwrap();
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
        let (_, bytes, diagnostic) = tokio::try_join!(send, receive, provider_error(stderr))?;
        if !child.wait().await?.success() {
            return Err(std::io::Error::other(diagnostic));
        }
        Ok(bytes)
    };
    let bytes = timeout(Duration::from_secs(seconds), exchange)
        .await
        .map_err(|_| "Session timed out. Check for external work before retrying.")?
        .map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|_| "Expected UTF-8 from session.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn diagnostics_are_opt_in_bounded_and_single_line() {
        for (input, expected) in [
            ("not for the operator", "Session exited unsuccessfully."),
            (
                "FACTORY_ERROR: Review the thread.\nprivate details",
                "Review the thread.",
            ),
            (
                "FACTORY_ERROR: \x1b[31mbad",
                "Session exited unsuccessfully.",
            ),
        ] {
            assert_eq!(provider_error(input.as_bytes()).await.unwrap(), expected);
        }
        let large = "FACTORY_ERROR: ".to_owned() + &"a".repeat(100000);
        assert_eq!(
            provider_error(large.as_bytes()).await.unwrap(),
            "Session exited unsuccessfully."
        );
    }
}
