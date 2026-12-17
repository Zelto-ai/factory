mod cli;
mod editor;
mod git;
mod mcp;
mod server;
use factory::{engine, session};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use engine::{Decision, Run, Sessions, Workspace, check_text};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::Mutex;

const FILE: &str = "factory.json";
const HISTORY: &str = ".factory/runs.json";

#[derive(Default)]
struct App {
    sessions: Sessions,
    write: Mutex<()>,
}
type Shared = Arc<App>;
type ResultJson = Result<Json<Value>, Error>;
struct Error(String);
impl From<String> for Error {
    fn from(value: String) -> Self {
        Self(value)
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (StatusCode::BAD_REQUEST, self.0).into_response()
    }
}

fn workspace() -> Result<Workspace, String> {
    let bytes = fs::read(FILE).map_err(|e| e.to_string())?;
    let data: Workspace = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    data.validate()?;
    Ok(data)
}

fn history() -> Result<Vec<Run>, String> {
    match fs::read(HISTORY) {
        Ok(data) => serde_json::from_slice(&data).map_err(|e| e.to_string()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(err) => Err(err.to_string()),
    }
}

fn save(file: &str, data: &impl Serialize) -> Result<(), String> {
    let mut bytes = serde_json::to_vec_pretty(data).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    let tmp = format!("{file}.tmp-{}", std::process::id());
    fs::write(&tmp, bytes)
        .and_then(|_| fs::rename(tmp, file))
        .map_err(|e| e.to_string())
}

async fn state(State(app): State<Shared>) -> ResultJson {
    Ok(Json(
        json!({"workspace": workspace()?, "runs":history()?, "sessions":app.sessions.keys().collect::<Vec<_>>(), "git":git::status()}),
    ))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Edit {
    Save {
        workspace: Workspace,
    },
    Start {
        pipeline: String,
        input: String,
    },
    Decide {
        id: String,
        index: usize,
        decision: Decision,
        text: String,
    },
    Commit {
        message: String,
    },
}
#[derive(Deserialize)]
struct Request {
    base: Workspace,
    #[serde(flatten)]
    edit: Edit,
}

async fn edit(State(app): State<Shared>, Json(req): Json<Request>) -> ResultJson {
    let _guard = app
        .write
        .try_lock()
        .map_err(|_| "Factory is busy. Try again after the current step.".to_string())?;
    let current = workspace()?;
    if json!(current) != json!(req.base) {
        return Err(Error(
            "Pipelines changed on disk. Reload before continuing.".into(),
        ));
    }
    let mut response = json!({});
    match req.edit {
        Edit::Save { workspace } => {
            workspace.validate()?;
            save(FILE, &workspace)?;
        }
        Edit::Commit { message } => git::commit(&message)?,
        action => {
            let mut runs = history()?;
            let run = match action {
                Edit::Start { pipeline, input } => {
                    check_text(&input)?;
                    let now = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default();
                    let run = Run {
                        id: now.as_nanos().to_string(),
                        started: now.as_secs(),
                        plan: current.plan(&pipeline)?,
                        input,
                        outputs: Vec::new(),
                        rejected: false,
                        failure: None,
                    };
                    runs.insert(0, run);
                    &mut runs[0]
                }
                Edit::Decide {
                    id,
                    index,
                    decision,
                    text,
                } => {
                    let run = runs
                        .iter_mut()
                        .find(|r| r.id == id)
                        .ok_or("Unknown run.".to_string())?;
                    run.decide(index, decision, text)?;
                    run
                }
                _ => unreachable!(),
            };
            response["id"] = json!(run.id);
            if let Err(err) = run.advance(&app.sessions).await {
                response["error"] = json!(err);
                run.failure = Some(err);
            }
            save(HISTORY, &runs)?;
        }
    }
    Ok(Json(response))
}

fn local_port() -> std::io::Result<u16> {
    let Some(home) = std::env::home_dir() else {
        return Ok(4141);
    };
    let path = home.join(".config/factory/port");
    match fs::read_to_string(&path) {
        Ok(value) => value
            .trim()
            .parse::<std::num::NonZeroU16>()
            .map(|port| port.get())
            .map_err(|_| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("Expected a port from 1 to 65535 in {}", path.display()),
                )
            }),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(4141),
        Err(err) => Err(err),
    }
}

async fn local_only(State(port): State<u16>, req: axum::extract::Request, next: Next) -> Response {
    let headers: &HeaderMap = req.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default();
    if (host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}"))
        || headers
            .get(header::ORIGIN)
            .is_some_and(|o| o.as_bytes() != format!("http://{host}").as_bytes())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut res = next.run(req).await;
    res.headers_mut().insert(header::CONTENT_SECURITY_POLICY, "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'".parse().unwrap());
    res.headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    res
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if factory::runtime::project_worker::initialize().await? {
        return Ok(());
    }
    let result = cli::run().await;
    if let Err(error) = result {
        eprintln!("{error}");
        std::process::exit(1);
    }
    Ok(())
}

async fn legacy() -> Result<(), Box<dyn std::error::Error>> {
    let port = local_port()?;
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    if !Path::new(FILE).exists() {
        return Err("Start Factory from a directory containing factory.json.".into());
    }
    workspace()?;
    fs::create_dir_all(".factory")?;
    let app = Arc::new(App {
        sessions: session::load()?,
        ..App::default()
    });
    let router = Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/style.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    include_str!("../web/style.css"),
                )
            }),
        )
        .route(
            "/app.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    include_str!("../web/app.js"),
                )
            }),
        )
        .route(
            "/icon.svg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../ui/public/assets/app-blue.svg"),
                )
            }),
        )
        .route(
            "/factory-light.svg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../ui/public/assets/factory-light.svg"),
                )
            }),
        )
        .route(
            "/factory-dark.svg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../ui/public/assets/factory-dark.svg"),
                )
            }),
        )
        .route("/api/state", get(state))
        .route("/api/edit", post(edit))
        .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(port, local_only))
        .with_state(app);
    println!("Factory is ready at http://127.0.0.1:{port}");
    axum::serve(listener, router).await?;
    Ok(())
}
