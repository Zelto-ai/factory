//! Local control plane. Proxy only individual signed hooks or the authenticated MCP endpoint.
mod accounts;
use accounts::Accounts;
use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use factory::{
    service::{
        Action, Service, StateRead, now, storage,
        update::{self, Launch},
    },
    triggers::{self, Delivery},
};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{net::TcpListener, time::sleep};

type Shared = Arc<Service>;
type ApiError = (StatusCode, Json<Value>);
fn bad(error: String) -> ApiError {
    (StatusCode::BAD_REQUEST, Json(json!({"error":error})))
}
async fn state(
    State(app): State<Shared>,
    Extension(accounts): Extension<Accounts>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user = accounts.require(&headers)?;
    if user.owner {
        return state_response(&app, &headers, now());
    }
    let mut body = app.state().map_err(bad)?;
    Service::filter_state(&user, &mut body);
    Ok(Json(body).into_response())
}

fn state_response(app: &Service, headers: &HeaderMap, at: i64) -> Result<Response, ApiError> {
    let matches = |token: &str| {
        let quoted = format!("\"{token}\"");
        headers
            .get_all(header::IF_NONE_MATCH)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .map(str::trim)
            .any(|tag| tag == "*" || tag.strip_prefix("W/").unwrap_or(tag) == quoted)
    };
    let (mut response, revision) = match app.conditional_state(at, matches).map_err(bad)? {
        StateRead::Unchanged(tag) => (StatusCode::NOT_MODIFIED.into_response(), Some(tag)),
        StateRead::Fresh { body, revision } => (Json(body).into_response(), revision),
    };
    if let Some(token) = revision {
        response
            .headers_mut()
            .insert(header::ETAG, format!("W/\"{token}\"").parse().unwrap());
    }
    Ok(response)
}
async fn command(
    State(app): State<Shared>,
    Extension(accounts): Extension<Accounts>,
    headers: HeaderMap,
    body: Result<Json<Action>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let user = accounts.require(&headers)?;
    let Json(action) = body.map_err(|e| (e.status(), Json(json!({"error":e.body_text()}))))?;
    let permit = match &action {
        Action::Security { request, .. } if request.accepts_secret() => {
            Some(accounts.password_attempt()?)
        }
        _ => None,
    };
    let result = if matches!(
        action,
        Action::Profile { .. }
            | Action::Security { .. }
            | Action::T3 { .. }
            | Action::AgentConnection { .. }
            | Action::InstallCli { .. }
            | Action::InstallAgent { .. }
            | Action::Listener { .. }
            | Action::BoardSync { .. }
            | Action::Update { .. }
            | Action::Storage { .. }
            | Action::Messages { .. }
            | Action::Discussion { .. }
            | Action::Channels { .. }
            | Action::Chat { .. }
    ) {
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            app.execute_as(&user, action)
        })
        .await
        .map_err(|_| bad("Setup interrupted.".into()))?
    } else {
        app.execute_as(&user, action)
    };
    result.map(Json).map_err(|e| {
        if e.starts_with("Forbidden") {
            (StatusCode::FORBIDDEN, Json(json!({"error":e})))
        } else {
            bad(e)
        }
    })
}
async fn remote_mcp(
    State(app): State<Shared>,
    Extension(accounts): Extension<Accounts>,
    mut request: axum::extract::Request,
) -> Result<Response, ApiError> {
    let scope = accounts.mcp_scope(request.headers())?;
    request.headers_mut().remove(header::AUTHORIZATION);
    request.headers_mut().remove(header::COOKIE);
    Ok(crate::mcp::remote::serve(app, scope, request).await)
}

async fn hook(
    State(app): State<Shared>,
    Path((workspace, id)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let unavailable = || {
        (
            StatusCode::NOT_FOUND,
            Json(json!({"error":"No active webhook."})),
        )
    };
    let cfg = app.config().map_err(|_| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({"error":"Configuration unavailable."})),
        )
    })?;
    let ws = cfg.workspace(&workspace).map_err(|_| unavailable())?;
    let (_, t) = ws
        .triggers()
        .find(|(dest, t)| dest.enabled() && t.id == id)
        .ok_or_else(unavailable)?;
    match triggers::receive(&ws.id, t, &headers, &body, now())
        .map_err(|(status, e)| (status, Json(json!({"error":e}))))?
    {
        Delivery::Challenge(challenge) => Ok(challenge.into_response()),
        Delivery::Ignore => Ok(StatusCode::OK.into_response()),
        Delivery::Task { id, input } => {
            let task = app
                .runtime
                .run_triggered(ws, &t.id, &input, &id)
                .map_err(|_| {
                    (
                        StatusCode::SERVICE_UNAVAILABLE,
                        Json(json!({"error":"Could not queue task."})),
                    )
                })?;
            Ok(Json(json!({"id":task.id})).into_response())
        }
    }
}

async fn local(State(port): State<u16>, req: axum::extract::Request, next: Next) -> Response {
    let headers = req.headers();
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
    res.headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    res.headers_mut().insert(header::CONTENT_SECURITY_POLICY,"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'".parse().unwrap());
    res
}

fn router(app: Shared, port: u16, accounts: Accounts) -> Router {
    let api = Router::new()
        .route("/", get(crate::editor::file))
        .route("/fonts.txt", get(crate::editor::file))
        .route("/manifest.webmanifest", get(crate::editor::file))
        .route("/service-worker.js", get(crate::editor::file))
        .route("/offline.html", get(crate::editor::file))
        .route(
            "/favicon.ico",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../ui/public/assets/app-blue.svg"),
                )
            }),
        )
        .route("/assets/{name}", get(crate::editor::file))
        .route(
            "/api/v1/session",
            get(accounts::session)
                .post(accounts::authenticate)
                .layer(DefaultBodyLimit::max(8192)),
        )
        .route(
            "/api/v1/pictures/{workspace}/{user}/{revision}",
            get(accounts::picture),
        )
        .route("/api/v1/mcp", post(remote_mcp))
        .route("/api/v1/state", get(state))
        .route("/api/v1/command", post(command))
        .layer(DefaultBodyLimit::max(12 * 1024 * 1024))
        .layer(Extension(accounts))
        .layer(middleware::from_fn_with_state(port, local));
    let hooks = Router::new()
        .route("/hooks/{workspace}/{trigger}", post(hook))
        .layer(DefaultBodyLimit::max(256 * 1024));
    api.merge(hooks).with_state(app)
}

async fn worker(app: Shared) {
    loop {
        // An update holds new claims here until the server restarts.
        let busy = app.updates.working().await;
        if app.updates.is_closing() {
            return;
        }
        let pause = match app.config() {
            Ok(cfg) => match app.runtime.tick(&cfg, &app.sessions).await {
                Ok(true) => 0,
                Ok(false) => 400,
                Err(e) => {
                    eprintln!("Worker paused: {e}");
                    2400
                }
            },
            Err(_) => 1400,
        };
        drop(busy);
        if pause == 0 {
            tokio::task::yield_now().await;
        } else {
            sleep(Duration::from_millis(pause)).await;
        }
    }
}

async fn persist_activity(app: Shared, mut stop: tokio::sync::oneshot::Receiver<()>) {
    loop {
        let closing = tokio::select! {
            _ = sleep(storage::INTERVAL) => false,
            _ = &mut stop => true,
        };
        let service = app.clone();
        if !matches!(
            tokio::task::spawn_blocking(move || service.flush_mcp_activity()).await,
            Ok(Ok(()))
        ) {
            eprintln!("Could not save MCP activity timestamps.");
        }
        let service = app.clone();
        if !matches!(
            tokio::task::spawn_blocking(move || service.flush_storage()).await,
            Ok(Ok(()))
        ) {
            eprintln!("Could not confirm recent task changes on disk.");
        }
        if closing {
            break;
        }
    }
}

async fn scheduler(app: Shared) {
    while !app.updates.is_closing() {
        if let Err(e) = app.config().and_then(|cfg| app.schedule(&cfg, now())) {
            eprintln!("Check the factory definition or task store: {e}");
        }
        sleep(Duration::from_secs(5)).await;
    }
}

/// Bind before opening the project. A busy port says nothing about a release.
pub async fn bind(port: u16) -> Result<TcpListener, String> {
    TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| format!("Could not bind port {port}: {e}"))
}

/// The Mac app supplies a private project directory. Never replace a damaged
/// definition or attach old history to a new starter after a file was lost.
pub async fn desktop(config: &std::path::Path) -> Result<(), String> {
    use std::io::Write;
    if !crate::editor::embedded() {
        return Err("The bundled editor is missing. Reinstall Factory.".into());
    }
    let listener = bind(0).await?;
    if !config.try_exists().map_err(|e| e.to_string())? {
        if config
            .with_file_name(".factory")
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            return Err("The project is missing factory.yaml. Restore it from a backup.".into());
        }
        let mut file =
            tempfile::NamedTempFile::new_in(config.parent().unwrap_or(std::path::Path::new(".")))
                .map_err(|e| e.to_string())?;
        file.write_all(factory::service::Template::Support.definition())
            .map_err(|e| e.to_string())?;
        file.persist_noclobber(config).map_err(|e| e.to_string())?;
    }
    serve(Service::open(config)?, listener, 2, false, true).await
}

/// The write end belongs only to the app. EOF also covers a crash or force quit.
/// A detached thread lets SIGTERM shut down even if stdin is still open.
async fn app_closed() {
    use std::io::Read;
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let _ = std::io::stdin().read(&mut [0u8]);
        let _ = tx.send(());
    });
    let _ = rx.await;
}

pub async fn serve(
    service: Service,
    listener: TcpListener,
    workers: u8,
    local_no_auth: bool,
    desktop: bool,
) -> Result<(), String> {
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let accounts = Accounts::new(&service, port, local_no_auth)?;
    let app = Arc::new(service);
    let ipc = factory::service::listener_ipc::serve(app.clone())?;
    let registry = app.listeners.clone();
    let config = app.config_path().to_owned();
    #[cfg(unix)]
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .map_err(|_| "Could not register shutdown signal.")?;
    #[cfg(unix)]
    let mut late = {
        use tokio::signal::unix::{SignalKind, signal};
        let open =
            |kind| signal(kind).map_err(|_| "Could not register shutdown signal.".to_owned());
        (
            open(SignalKind::terminate())?,
            open(SignalKind::interrupt())?,
        )
    };
    for _ in 0..workers {
        tokio::spawn(worker(app.clone()));
    }
    tokio::spawn(scheduler(app.clone()));
    // Only advertise the kernel-assigned port after acquiring the project lock.
    if desktop {
        println!("{}", json!({"port":port}));
    }
    eprintln!("Factory is ready at http://127.0.0.1:{port}");
    if let Err(error) = app.confirm_update() {
        eprintln!("Could not record the update. {error}");
    }
    let (restart, mut restarting) = tokio::sync::watch::channel(None);
    let service = app.clone();
    #[cfg(target_os = "linux")]
    let monitor = crate::watchdog::start(port)?;
    let (stop_activity, stop) = tokio::sync::oneshot::channel();
    let activity = tokio::spawn(persist_activity(app.clone(), stop));
    let server = axum::serve(listener, router(app, port, accounts)).with_graceful_shutdown({
        let service = service.clone();
        async move {
            let stop = async {
                #[cfg(unix)]
                tokio::select! {
                    _ = tokio::signal::ctrl_c() => (),
                    _ = term.recv() => (),
                }
                #[cfg(not(unix))]
                let _ = tokio::signal::ctrl_c().await;
            };
            tokio::select! {
                _ = stop => (),
                _ = app_closed(), if desktop => (),
                ready = update::watch(service), if !desktop => { let _ = restart.send(Some(ready)); }
            }
        }
    });
    // A stalled client must not hold up an update. A normal stop still waits.
    let overdue = async {
        if restarting.wait_for(Option::is_some).await.is_err() {
            std::future::pending::<()>().await;
        }
        sleep(Duration::from_secs(30)).await;
    };
    let result = tokio::select! {
        result = server => result,
        _ = overdue => Ok(()),
    };
    #[cfg(target_os = "linux")]
    if let Some(monitor) = monitor {
        monitor.abort();
    }
    service.updates.close();
    let _ = stop_activity.send(());
    let _ = activity.await;
    if desktop {
        service.updates.drain().await;
    }
    // Worker tasks also own the service. Explicitly stop listeners before
    // relinquishing the per-project lock to the next server.
    registry.shutdown();
    drop(ipc);
    result.map_err(|e| e.to_string())?;
    if restarting.borrow().is_some() {
        // Honor a stop request that arrived while the update was finishing.
        #[cfg(unix)]
        if tokio::select! {
            biased;
            _ = late.0.recv() => true,
            _ = late.1.recv() => true,
            _ = std::future::ready(()) => false,
        } {
            return Ok(());
        }
        // The guard inside keeps workers idle until exec replaces them.
        return Err(update::relaunch(
            &config,
            Launch {
                port,
                workers,
                local_no_auth,
            },
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[tokio::test]
    async fn state_validators_track_http_external_file_clock_and_restart_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("factory.yaml");
        let yaml = "version: 1\nworkspaces: [{id: test, name: Demo}]\n";
        fs::write(&path, yaml).unwrap();
        let app = Service::open(&path).unwrap();
        let other = Service::open(&path).unwrap();
        let at = 1_800_000_000;
        let mut headers = HeaderMap::new();
        let refresh = |service: &Service, headers: &mut HeaderMap, time| {
            let response = state_response(service, headers, time).unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let tag = response.headers()[header::ETAG].clone();
            assert_ne!(headers.get(header::IF_NONE_MATCH), Some(&tag));
            headers.insert(header::IF_NONE_MATCH, tag);
        };
        refresh(&app, &mut headers, at);
        let response = state_response(&app, &headers, at + 59).unwrap();
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            response.headers()[header::ETAG],
            headers[header::IF_NONE_MATCH]
        );
        assert!(
            axum::body::to_bytes(response.into_body(), 0)
                .await
                .unwrap()
                .is_empty()
        );

        app.runtime.set_paused("test", true).unwrap();
        refresh(&app, &mut headers, at);
        other.runtime.set_paused("test", false).unwrap();
        refresh(&app, &mut headers, at);
        fs::write(&path, yaml.replace("Demo", "Live")).unwrap();
        refresh(&app, &mut headers, at);
        refresh(&app, &mut headers, at + 60);
        let reopened = Service::open(&path).unwrap();
        refresh(&reopened, &mut headers, at + 60);
        fs::write(&path, "invalid").unwrap();
        assert!(state_response(&reopened, &headers, at + 60).is_err());
    }

    #[test]
    fn concurrent_change_suppresses_the_validator_for_a_mixed_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("factory.yaml");
        fs::write(&path, "version: 1\nworkspaces: [{id: test, name: Demo}]\n").unwrap();
        let app = Service::open(&path).unwrap();
        let read = app
            .conditional_state(now(), |_| {
                app.runtime.set_paused("test", true).unwrap();
                false
            })
            .unwrap();
        assert!(matches!(read, StateRead::Fresh { revision: None, .. }));
    }
}
