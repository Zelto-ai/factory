//! Local control plane. Publish only an individual signed hook via a reverse proxy.
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use factory::{
    service::{Action, Service, now},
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
async fn state(State(app): State<Shared>) -> Result<Json<Value>, ApiError> {
    app.state().map(Json).map_err(bad)
}
async fn command(
    State(app): State<Shared>,
    body: Result<Json<Action>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let Json(action) = body.map_err(|e| (e.status(), Json(json!({"error":e.body_text()}))))?;
    app.execute(action).map(Json).map_err(bad)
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
        .find(|(a, t)| a.enabled && t.id == id)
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

fn router(app: Shared, port: u16) -> Router {
    let api = Router::new()
        .route("/", get(crate::editor::file))
        .route("/fonts.txt", get(crate::editor::file))
        .route(
            "/favicon.ico",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../assets/icon.svg"),
                )
            }),
        )
        .route("/assets/{name}", get(crate::editor::file))
        .route("/api/v1/state", get(state))
        .route("/api/v1/command", post(command))
        .layer(DefaultBodyLimit::max(12 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(port, local));
    let hooks = Router::new()
        .route("/hooks/{workspace}/{trigger}", post(hook))
        .layer(DefaultBodyLimit::max(256 * 1024));
    api.merge(hooks).with_state(app)
}

async fn worker(app: Shared) {
    loop {
        match app.config() {
            Ok(cfg) => match app.runtime.tick(&cfg, &app.sessions).await {
                Ok(true) => {
                    tokio::task::yield_now().await;
                    continue;
                }
                Ok(false) => {}
                Err(e) => {
                    eprintln!("Worker paused: {e}");
                    sleep(Duration::from_secs(2)).await;
                }
            },
            Err(_) => sleep(Duration::from_secs(1)).await,
        }
        sleep(Duration::from_millis(400)).await;
    }
}

async fn scheduler(app: Shared) {
    loop {
        if let Err(e) = app.config().and_then(|cfg| app.schedule(&cfg, now())) {
            eprintln!("Check the factory definition or task store: {e}");
        }
        sleep(Duration::from_secs(5)).await;
    }
}

pub async fn serve(service: Service, port: u16, workers: u8) -> Result<(), String> {
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| format!("Could not bind port {port}: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let app = Arc::new(service);
    for _ in 0..workers {
        tokio::spawn(worker(app.clone()));
    }
    tokio::spawn(scheduler(app.clone()));
    eprintln!("Factory is ready at http://127.0.0.1:{port}");
    axum::serve(listener, router(app, port))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .map_err(|e| e.to_string())
}
