//! Workspace-scoped T3 Connect client. The worker never reads a token from YAML.
use crate::{model::Agent, runtime::Task};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
#[derive(
    Debug, Clone, Copy, clap::ValueEnum, serde::Deserialize, serde::Serialize, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    Status,
    Connect,
    Refresh,
    Disconnect,
}
const HELPER: &str = concat!(
    include_str!("../../integrations/t3/discover.mjs"),
    "\n",
    include_str!("../../integrations/t3/connect.mjs")
);
fn file(project: &Path, workspace: &str) -> Result<PathBuf, String> {
    let key = hex::encode(Sha256::digest(json!([project, workspace]).to_string()));
    Ok(
        PathBuf::from(std::env::var_os("HOME").ok_or("Set HOME to use T3.")?)
            .join(".config/zelto-factory/t3")
            .join(format!("{key}.json")),
    )
}
fn status(path: &Path) -> Result<Value, String> {
    let raw = match std::fs::read(path) {
        Ok(data) => serde_json::from_slice::<Value>(&data)
            .map_err(|_| "Invalid T3 connection. Reconnect in Settings.")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(json!({"connected":false,"environments":[]}));
        }
        Err(_) => return Err("Cannot read T3 connection.".into()),
    };
    let now = super::now();
    let pending = raw["pendingUntil"].as_i64().is_some_and(|v| v > now);
    let connected = raw["token"].is_string() && raw["expires"].as_i64().is_some_and(|v| v > now);
    let mut result = json!({"connected":connected,"pending":pending,"url":raw["url"],"environments":if connected{raw["environments"].clone()}else{json!([])}});
    if raw["error"].is_string() {
        result["error"] = raw["error"].clone();
    } else if !pending && !connected {
        result["error"] = json!("T3 authorization expired. Connect again.");
    }
    Ok(result)
}
pub fn configured(path: &Path, workspace: &str, agent: &Agent) -> bool {
    let Ok(v) = file(path, workspace).and_then(|f| status(&f)) else {
        return false;
    };
    let Ok([provider, model]) = serde_json::from_str::<[String; 2]>(&agent.model) else {
        return false;
    };
    rows(&v["environments"]).iter().any(|e| {
        e["id"] == agent.environment
            && rows(&e["projects"]).iter().any(|p| p["id"] == agent.repo)
            && rows(&e["providers"])
                .iter()
                .any(|p| p["id"] == provider && rows(&p["models"]).iter().any(|m| m["id"] == model))
    })
}
fn command() -> Command {
    let mut c = Command::new("node");
    c.args(["--input-type=module", "-e", HELPER])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH");
    c
}
const NODE: &str = "T3 Connect requires Node.js 24 on the worker host.";
fn response(bytes: &[u8]) -> Result<Value, String> {
    let v: Value = serde_json::from_slice(bytes)
        .map_err(|_| "No response from T3. Verify Node.js 24 and the MCP URL.")?;
    if let Some(message) = v["failure"].as_str() {
        return Err(message.into());
    }
    Ok(v)
}
pub fn manage(
    project: &Path,
    workspace: &str,
    operation: Operation,
    url: Option<String>,
) -> Result<Value, String> {
    let path = file(project, workspace)?;
    if matches!(operation, Operation::Status) {
        return status(&path);
    }
    if matches!(operation, Operation::Disconnect) {
        if let Err(e) = std::fs::remove_file(&path)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            return Err("Cannot remove T3 credentials.".into());
        }
        return status(&path);
    }
    let mut child = command().spawn().map_err(|_| NODE)?;
    let payload = json!({"file":path,"operation":operation,"url":url,"workspace":workspace});
    child
        .stdin
        .take()
        .unwrap()
        .write_all(payload.to_string().as_bytes())
        .map_err(|_| NODE)?;
    let mut line = Vec::new();
    let mut reader = BufReader::new(child.stdout.take().unwrap());
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    reader.read_until(b'\n', &mut line).map_err(|_| NODE)?;
    response(&line)
}
pub async fn execute(
    project: &Path,
    task: &Task,
    agent: &Agent,
    input: &str,
) -> Result<String, String> {
    let cfg = crate::model::Config::load(project)?;
    let saved = cfg.workspace(&task.workspace)?.agent(&task.agent)?;
    if !saved.enabled
        || json!(saved) != json!(agent)
        || !configured(project, &task.workspace, agent)
    {
        return Err("Check the saved T3 agent and workspace connection. Submit a new task.".into());
    }
    let payload = json!({"operation":"run","file":file(project,&task.workspace)?,"workspace":task.workspace,"task":task.id,"attempt":task.attempt,"agent":task.agent,"repo":agent.repo,"model":agent.model,"environment":agent.environment,"instructions":agent.instructions,"input":input,"created":task.created});
    let mut child = tokio::process::Command::from(command())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| NODE)?;
    use tokio::io::AsyncWriteExt;
    child
        .stdin
        .take()
        .unwrap()
        .write_all(payload.to_string().as_bytes())
        .await
        .map_err(|_| NODE)?;
    let output = child.wait_with_output().await.map_err(|_| NODE)?;
    let value = response(&output.stdout)?;
    let answer = value["answer"].as_str().ok_or("T3 returned no answer.")?;
    crate::engine::check_text(answer)?;
    Ok(answer.to_owned())
}

fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

pub(super) fn chat_models(project: &Path, workspace: &str) -> Result<Vec<String>, String> {
    let catalog = status(&file(project, workspace)?)?;
    let mut models = Vec::new();
    for env in rows(&catalog["environments"]) {
        for project in rows(&env["projects"]) {
            for provider in rows(&env["providers"]) {
                for model in rows(&provider["models"]) {
                    models.push(
                        json!([env["id"], project["id"], provider["id"], model["id"]]).to_string(),
                    );
                }
            }
        }
    }
    Ok(models)
}
pub(super) fn chat(
    project: &Path,
    workspace: &str,
    turn: &str,
    target: &str,
    prompt: &str,
    stop: &std::sync::atomic::AtomicBool,
) -> Result<String, String> {
    let [env, repo, provider, model] = serde_json::from_str::<[String; 4]>(target)
        .map_err(|_| "Select a T3 project and model.")?;
    let payload = json!({"operation":"run","file":file(project,workspace)?,"workspace":workspace,"agent":"chat","task":turn,"attempt":1,"environment":env,"repo":repo,"model":json!([provider,model]).to_string(),"instructions":"Respond only with the requested JSON. Do not run commands or change repository files.","input":prompt,"created":super::now()});
    let mut child = command().spawn().map_err(|_| NODE)?;
    child
        .stdin
        .take()
        .unwrap()
        .write_all(payload.to_string().as_bytes())
        .map_err(|_| NODE)?;
    let mut stream = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut stream, &mut bytes).map(|_| bytes)
    });
    while child.try_wait().map_err(|_| NODE)?.is_none() {
        if stop.load(std::sync::atomic::Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Stopped waiting for T3. Check the thread in T3.".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let bytes = reader.join().map_err(|_| NODE)?.map_err(|_| NODE)?;
    let output = response(&bytes)?;
    output["answer"]
        .as_str()
        .map(str::to_owned)
        .ok_or("No T3 answer.".into())
}
