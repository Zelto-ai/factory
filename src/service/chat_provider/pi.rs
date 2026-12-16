//! Factory owns the Pi process, connection and exact destination. Project data
//! only selects a model from the active workspace connection's catalog.
use super::{Host, PROBE, TURN, agents::valid_model, blocking, openrouter, run};
use crate::service::{
    agent_connection::{self, PiKey},
    mac_bundle,
};
use serde_json::{Value, json};
use std::{path::Path, sync::atomic::AtomicBool};
use tokio::process::Command;

const WORKER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/pi.mjs"));
const MISSING: &str = "This build is missing Pi or Node. Install the complete Factory app.";
const LOCAL: &str =
    "Start Ollama with an installed local chat model, or connect Pi with an OpenRouter key.";
const INVALID: &str = "Choose a model listed for the current Pi connection.";

fn command(cwd: &Path) -> Result<Command, String> {
    if WORKER.is_empty() {
        return Err(MISSING.into());
    }
    let mut cmd = if let Some(bundle) = mac_bundle() {
        Command::new(bundle.join("Helpers/node"))
    } else {
        Host::current().command("node", cwd).map_err(|_| MISSING)?
    };
    cmd.env_clear()
        .current_dir(cwd)
        .env("HOME", cwd)
        .env("TMPDIR", cwd);
    let worker = cwd.join("worker.mjs");
    std::fs::write(&worker, WORKER).map_err(|_| MISSING)?;
    cmd.arg(worker);
    Ok(cmd)
}

fn port() -> u16 {
    std::env::var("FACTORY_PI_OLLAMA_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(11434)
}

pub(crate) fn valid(model: &str) -> bool {
    match model.split_once('/') {
        Some(("ollama", id)) => valid_model(id) && !id.to_ascii_lowercase().contains("cloud"),
        Some(("openrouter", id)) => openrouter::model_id(id),
        _ => false,
    }
}

async fn catalog(cloud: bool) -> Result<Vec<String>, String> {
    let mut ids = if cloud {
        openrouter::models()
            .await?
            .into_iter()
            .map(|id| format!("openrouter/{id}"))
            .collect::<Vec<_>>()
    } else {
        let response = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(PROBE)
            .build()
            .map_err(|_| LOCAL)?
            .get(format!("http://127.0.0.1:{}/api/tags", port()))
            .send()
            .await
            .map_err(|_| LOCAL)?;
        let data = openrouter::read_json(response, 1024 * 1024)
            .await
            .map_err(|_| LOCAL)?;
        data["models"]
            .as_array()
            .ok_or(LOCAL)?
            .iter()
            .filter(|row| row["remote_host"].is_null() && row["remote_model"].is_null())
            .filter_map(|row| row["name"].as_str())
            .map(|id| format!("ollama/{id}"))
            .collect()
    };
    ids.retain(|id| valid(id));
    ids.truncate(1024);
    if ids.is_empty() {
        return Err(if cloud { INVALID } else { LOCAL }.into());
    }
    Ok(ids)
}

pub(crate) fn probe(cloud: bool) -> Value {
    let result = blocking(|rt, cwd| {
        let mut cmd = command(cwd)?;
        cmd.arg("--check");
        rt.block_on(run(cmd, None, &AtomicBool::new(false), PROBE))
            .map_err(|_| MISSING)?;
        rt.block_on(catalog(cloud))
    });
    let detail = match &result {
        Err(error) => error.as_str(),
        Ok(_) if cloud => {
            "Pi runs inside Factory. OpenRouter and its providers receive inputs and may charge for model use. The key is checked on first use."
        }
        Ok(_) => "Pi runs inside Factory using local Ollama. No shell or file tools.",
    };
    json!({"id":"pi","name":"Pi","available":result.is_ok(),"detail":detail,"models":result.as_ref().ok().cloned().unwrap_or_default()})
}

pub(crate) fn connection(project: &Path, workspace: &str) -> Result<Option<PiKey>, String> {
    agent_connection::pi_key(project, workspace)
}

pub(crate) fn check(
    project: &Path,
    workspace: &str,
    model: &str,
    effort: Option<&str>,
) -> Result<(), String> {
    let cloud = connection(project, workspace)?.is_some();
    if effort.is_some()
        || !blocking(|rt, _| rt.block_on(catalog(cloud)))?
            .iter()
            .any(|m| m == model)
    {
        return Err(INVALID.into());
    }
    Ok(())
}

pub(crate) fn answer(
    key: Option<PiKey>,
    model: &str,
    system: &str,
    input: &str,
    cancel: &AtomicBool,
) -> Result<String, String> {
    blocking(|rt, cwd| {
        let cmd = command(cwd)?;
        if !rt
            .block_on(catalog(key.is_some()))?
            .iter()
            .any(|id| id == model)
        {
            return Err(INVALID.into());
        }
        let (_, id) = model.split_once('/').ok_or(INVALID)?;
        let request =
            json!({"key":key,"port":port(),"model":id,"systemPrompt":system,"input":input})
                .to_string();
        let text = rt
            .block_on(run(cmd, Some(&request), cancel, TURN))
            .map_err(|e| {
                if e == super::FAILED {
                    "Pi could not finish the response. Check the model, connection and credentials."
                        .to_string()
                } else {
                    e
                }
            })?;
        crate::engine::check_text(&text)?;
        Ok(text)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pi_targets_are_model_ids_with_an_explicit_service() {
        assert!(valid("ollama/llama3:latest"));
        assert!(valid("openrouter/example/chat:free"));
        for model in [
            "default",
            "ollama/",
            "ollama/a:cloud",
            "ollama/../model",
            "ollama/--arg",
            "openrouter/no-vendor",
            "openrouter/model/b:batch",
            "https://elsewhere.test",
        ] {
            assert!(!valid(model), "{model}");
        }
    }
}
