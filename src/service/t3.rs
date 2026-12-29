//! Workspace-scoped T3 Connect client. The worker never reads a token from YAML.
pub use super::ConnectionOperation as Operation;
use crate::{model::Agent, runtime::Task};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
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
const DEFAULT: &str = "default";
fn validate(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.chars().count() > 48
        || name.trim() != name
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || " -_.".contains(c))
    {
        return Err("Use 1–48 letters, numbers, spaces, periods, hyphens or underscores for the T3 connection name.".into());
    }
    Ok(())
}
fn named(base: &Path, name: &str) -> Result<PathBuf, String> {
    validate(name)?;
    if name == DEFAULT {
        return Ok(base.to_owned());
    }
    Ok(base
        .with_extension("connections")
        .join(format!("{}.json", hex::encode(name))))
}
fn names(base: &Path) -> Result<Vec<String>, String> {
    let mut result = Vec::new();
    if base.is_file() {
        result.push(DEFAULT.to_owned());
    }
    let dir = base.with_extension("connections");
    if dir.is_dir() {
        for entry in std::fs::read_dir(dir).map_err(|_| "Cannot list T3 connections.")? {
            let path = entry.map_err(|_| "Cannot read T3 connection.")?.path();
            if path.extension().is_none_or(|s| s != "json") {
                continue;
            }
            if let Some(name) = path
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|s| hex::decode(s).ok())
                .and_then(|b| String::from_utf8(b).ok())
                && name != DEFAULT
                && validate(&name).is_ok()
            {
                result.push(name)
            }
        }
    }
    result.sort();
    Ok(result)
}
// Original IDs stay valid for the first connection. Named targets include
// the connection, even when two servers advertise identical environment IDs.
fn resolve(base: &Path, env: &str) -> Result<(PathBuf, String), String> {
    if let Some(raw) = env.strip_prefix("t3:") {
        let (key, id) = raw.split_once(':').ok_or("Invalid T3 target.")?;
        let name = hex::decode(key)
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .ok_or("Invalid T3 connection.")?;
        return Ok((named(base, &name)?, id.to_owned()));
    }
    Ok((base.to_owned(), env.to_owned()))
}
fn aggregate(base: &Path) -> Result<Value, String> {
    let ids = names(base)?;
    let mut connections = vec![];
    let mut environments = vec![];
    let mut result = json!({"connected":false,"pending":false});
    for name in &ids {
        let mut c = status(&named(base, name)?)?;
        c["id"] = json!(name);
        c["name"] = json!(name);
        if c["connected"] == true {
            result["connected"] = json!(true)
        }
        if c["pending"] == true {
            result["pending"] = json!(true)
        }
        if ids.len() == 1 {
            for field in ["url", "error"] {
                if !c[field].is_null() {
                    result[field] = c[field].clone()
                }
            }
        }
        if let Some(envs) = c["environments"].as_array_mut() {
            for env in envs {
                let id = env["id"].as_str().ok_or("Missing T3 environment ID.")?;
                if name != DEFAULT {
                    env["id"] = json!(format!("t3:{}:{id}", hex::encode(name)));
                } else if id.starts_with("t3:") {
                    return Err("Invalid default T3 environment ID.".into());
                }
                let mut item = env.clone();
                if ids.len() > 1 || name != DEFAULT {
                    item["name"] = json!(format!(
                        "{} · {}",
                        name,
                        env["name"].as_str().unwrap_or("T3")
                    ))
                }
                environments.push(item);
            }
        }
        connections.push(c);
    }
    result["connections"] = json!(connections);
    result["environments"] = json!(environments);
    Ok(result)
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
    let connected = raw["token"].as_str().is_some_and(|v| !v.is_empty())
        && raw["expires"].as_i64().is_some_and(|v| v > now);
    let mut result = json!({"connected":connected,"pending":pending,"url":raw["url"],"environments":if connected{raw["environments"].clone()}else{json!([])}});
    if raw["error"].is_string() {
        result["error"] = raw["error"].clone();
    } else if !pending && !connected {
        result["error"] = json!("T3 authorization expired. Connect again.");
    }
    Ok(result)
}
/// A workspace may have several connections. A broken or expired one must
/// neither hide the others nor make a regular state read fail.
pub(super) fn connected(project: &Path, workspace: &str) -> bool {
    let Ok(base) = file(project, workspace) else {
        return false;
    };
    // Skip deserializing potentially large environment catalogs on every poll.
    #[derive(serde::Deserialize)]
    struct Authorization {
        token: String,
        expires: i64,
    }
    let now = super::now();
    names(&base).unwrap_or_default().into_iter().any(|name| {
        named(&base, &name)
            .ok()
            .filter(|path| path.is_file())
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice::<Authorization>(&bytes).ok())
            .is_some_and(|record| !record.token.is_empty() && record.expires > now)
    })
}
pub(super) fn connection_key(project: &Path, workspace: &str, agent: &Agent) -> Option<String> {
    let (target, _) = resolve(&file(project, workspace).ok()?, &agent.environment).ok()?;
    let record: Value = serde_json::from_slice(&std::fs::read(target).ok()?).ok()?;
    let token = record["token"].as_str()?;
    Some(hex::encode(Sha256::digest(token.as_bytes())))
}

pub fn configured(path: &Path, workspace: &str, agent: &Agent) -> bool {
    let Ok(v) = file(path, workspace).and_then(|f| aggregate(&f)) else {
        return false;
    };
    let Ok([provider, model]) = serde_json::from_str::<[String; 2]>(&agent.model) else {
        return false;
    };
    rows(&v["environments"]).iter().any(|e| {
        e["id"] == agent.environment
            && rows(&e["projects"]).iter().any(|p| p["id"] == agent.repo)
            && rows(&e["providers"]).iter().any(|p| {
                p["id"] == provider
                    && rows(&p["models"]).iter().any(|m| {
                        m["id"] == model
                            && agent
                                .reasoning_effort
                                .as_ref()
                                .is_none_or(|level| rows(&m["efforts"]).iter().any(|v| v == level))
                    })
                    && p.get("supportedRuntimeModes")
                        .is_none_or(|modes| rows(modes).contains(&json!(agent.runtime_mode)))
            })
    })
}
fn command() -> Command {
    let node =
        super::mac_bundle().map_or_else(|| PathBuf::from("node"), |dir| dir.join("Helpers/node"));
    let mut c = Command::new(node);
    c.args(["--input-type=module", "-e", HELPER])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("NODE_OPTIONS")
        .env_remove("OPENROUTER_API_KEY")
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
    connection: Option<String>,
) -> Result<Value, String> {
    let base = file(project, workspace)?;
    let name = connection.as_deref().unwrap_or(DEFAULT);
    let path = named(&base, name)?;
    let mut auth = None;
    match operation {
        Operation::Status => {}
        Operation::Disconnect => {
            // Serialize the removal with the Node OAuth callback's final
            // compare-and-replace. No credentials are stored in this lock.
            let _lock = if path.parent().is_some_and(Path::is_dir) {
                let lock = rusqlite::Connection::open(path.with_extension("json.lock"))
                    .map_err(|_| "Cannot lock T3 connection.")?;
                lock.execute_batch("BEGIN IMMEDIATE")
                    .map_err(|_| "T3 connection is busy. Try again.")?;
                Some(lock)
            } else {
                None
            };
            if let Err(e) = std::fs::remove_file(&path)
                && e.kind() != std::io::ErrorKind::NotFound
            {
                return Err("Cannot remove T3 credentials.".into());
            }
        }
        Operation::Connect => {
            let current = status(&path)?;
            if current["connected"] == true {
                return Err("This T3 connection name is in use. Choose a different name.".into());
            }
            if current["pending"] == true
                && !url
                    .as_deref()
                    .and_then(|s| reqwest::Url::parse(s).ok())
                    .is_some_and(|endpoint| current["url"] == endpoint.as_str())
            {
                return Err("This T3 connection is waiting for approval at another URL. Use the same MCP URL to restart or choose a different name.".into());
            }
            let reply = invoke(&path, workspace, operation, url, name)?;
            auth = Some(reply["authorizationUrl"].clone());
        }
        Operation::Refresh => {
            let ids = if connection.is_some() {
                vec![name.to_owned()]
            } else {
                names(&base)?
            };
            for id in ids {
                let target = named(&base, &id)?;
                if status(&target)?["connected"] == true {
                    invoke(&target, workspace, operation, None, &id)?;
                }
            }
        }
    }
    let mut result = aggregate(&base)?;
    if let Some(link) = auth {
        result["authorizationUrl"] = link;
    }
    Ok(result)
}
fn invoke(
    path: &Path,
    workspace: &str,
    operation: Operation,
    url: Option<String>,
    name: &str,
) -> Result<Value, String> {
    let mut child = command().spawn().map_err(|_| NODE)?;
    let payload = json!({"file":path,"operation":operation,"url":url,"workspace":workspace,"connection":name,"efforts":crate::model::T3_EFFORTS});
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
// Run receipts live beside the host connection, outside portable definitions.
// A new attempt, project or workspace must never inherit another run.
fn receipt(project: &Path, task: &Task) -> Result<PathBuf, String> {
    let key = hex::encode(Sha256::digest(
        json!([task.id, task.agent, task.attempt]).to_string(),
    ));
    Ok(file(project, &task.workspace)?
        .with_extension("runs")
        .join(format!("{key}.json")))
}

pub(crate) fn has_receipt(project: &Path, task: &Task) -> bool {
    receipt(project, task).is_ok_and(|path| path.is_file())
}

pub(super) fn thread_target(project: &Path, task: &Task) -> Option<Value> {
    let agent = task.snapshot.as_ref()?;
    if agent.provider != "t3-connect" || task.status != crate::runtime::Status::Running {
        return None;
    }
    let record: Value =
        serde_json::from_slice(&std::fs::read(receipt(project, task).ok()?).ok()?).ok()?;
    let (_, env) = resolve(&file(project, &task.workspace).ok()?, &agent.environment).ok()?;
    if record["environmentId"] != env {
        return None;
    }
    Some(json!({"environmentId":env,"threadId":record["threadId"].as_str()?}))
}

// Only the board decision can attest approval. An enabled review policy or
// approval language in the payload alone is not evidence of a decision.
fn review_context(task: &Task) -> Option<Value> {
    use crate::runtime::Status;
    // Picking or releasing a review appends another Review event.
    let decision = task
        .history
        .iter()
        .find(|event| event.status != Status::Review)?;
    if task.board.is_empty()
        || task.history.first()?.status != Status::Review
        || decision.status != Status::Queued
        || decision.text != "Board review approved"
    {
        return None;
    }
    Some(
        json!({"workspace":task.workspace,"board":task.board,"task":task.id,"approvedAt":decision.at}),
    )
}

pub async fn execute(
    project: &Path,
    task: &Task,
    agent: &Agent,
    instructions: &str,
    input: &str,
    previous: Option<&Task>,
) -> Result<String, String> {
    let cfg = crate::model::Config::load(project)?;
    let ws = cfg.workspace(&task.workspace)?;
    let mut saved = ws.agent(&task.agent)?.clone();
    // Recovery only reads the recorded run. A level change cannot affect that launch.
    let resume = task.reconnecting_to_t3();
    if resume {
        saved.reasoning_effort.clone_from(&agent.reasoning_effort);
        if agent.runtime_mode.supervised() {
            saved.runtime_mode = agent.runtime_mode;
        }
    }
    saved.auto_settle = agent.auto_settle;
    let unchanged = json!(saved) == json!(agent);
    if resume {
        saved.reasoning_effort = None;
    }
    if !saved.enabled || !unchanged || !configured(project, &task.workspace, &saved) {
        return Err("Check the saved T3 agent and workspace connection. Submit a new task.".into());
    }
    let (target, environment) = resolve(&file(project, &task.workspace)?, &agent.environment)?;
    let connection_key = if agent.runtime_mode.supervised() {
        None
    } else {
        connection_key(project, &task.workspace, agent)
    };
    let payload = json!({"operation":"run","receipt":receipt(project, task)?,"resume":resume,"runtimeMode":agent.runtime_mode,"connectionKey":connection_key,"file":target,"workspace":task.workspace,"task":task.id,"attempt":task.attempt,"agent":task.agent,"repo":agent.repo,"model":agent.model,"reasoningEffort":agent.reasoning_effort,"environment":environment,"instructions":instructions,"routing":task.routing_prompt(),"input":input,"review":review_context(previous.unwrap_or(task)),"revision":previous.map(|source|json!({"previousOutput":source.result_context(),"feedback":task.feedback})),"created":task.created,"maintenance":task.maintenance});
    let value = invoke_worker(payload).await?;
    let answer = value["answer"].as_str().ok_or("T3 returned no answer.")?;
    crate::engine::check_text(answer)?;
    Ok(answer.to_owned())
}

pub(crate) async fn settle_thread(
    project: &Path,
    task: &Task,
    agent: &Agent,
) -> Result<(), String> {
    let (target, environment) = resolve(&file(project, &task.workspace)?, &agent.environment)?;
    invoke_worker(json!({
        "operation":"settle", "file":target, "receipt":receipt(project,task)?,
        "environment":environment, "workspace":task.workspace,"repo":agent.repo,
        "task":task.id,"agent":task.agent,"attempt":task.attempt
    }))
    .await?;
    Ok(())
}

async fn invoke_worker(payload: Value) -> Result<Value, String> {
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
    response(&output.stdout)
}

fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

// Expose selector IDs and labels only, never relay URLs, authorization state or project paths.
pub(super) fn chat_catalog(project: &Path, workspace: &str, text: &str) -> Value {
    let lower = text.to_lowercase();
    if !super::chat_context::asks_about_reasoning(text)
        && ![
            "t3",
            "provider",
            "model",
            "repository",
            "environment",
            "repo ",
        ]
        .iter()
        .any(|word| lower.contains(word))
    {
        return Value::Null;
    }
    let Ok(catalog) = file(project, workspace).and_then(|path| aggregate(&path)) else {
        return Value::Null;
    };
    let label = |item: &Value| json!({"id":item["id"],"name":item["name"].as_str().or_else(||item["label"].as_str()).map(|v|super::chat_context::excerpt(v,96))});
    let mut result = Vec::new();
    let mut budget = 16000;
    for env in rows(&catalog["environments"]) {
        let mut entry = label(env);
        entry["projects"] = json!(
            rows(&env["projects"])
                .iter()
                .take(50)
                .map(label)
                .collect::<Vec<_>>()
        );
        entry["providers"] = json!(
            rows(&env["providers"])
                .iter()
                .take(10)
                .map(|p| {
                    let mut row = label(p);
                    row["models"] = json!(
                        rows(&p["models"])
                            .iter()
                            .take(30)
                            .map(|m| {
                                let mut model = label(m);
                                if let Some(levels) = m.get("efforts") {
                                    model["efforts"] = levels.clone();
                                }
                                model
                            })
                            .collect::<Vec<_>>()
                    );
                    row
                })
                .collect::<Vec<_>>()
        );
        let len = entry.to_string().len();
        if len > budget {
            break;
        }
        budget -= len;
        result.push(entry);
    }
    json!(result)
}

pub(super) fn chat_models(project: &Path, workspace: &str) -> Result<Vec<String>, String> {
    let catalog = aggregate(&file(project, workspace)?)?;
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
    let (target, env) = resolve(&file(project, workspace)?, &env)?;
    let payload = json!({"operation":"run","file":target,"workspace":workspace,"agent":"chat","task":turn,"attempt":1,"environment":env,"repo":repo,"model":json!([provider,model]).to_string(),"instructions":"Respond only with the requested JSON. Do not run commands or change repository files.","input":prompt,"created":super::now()});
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
