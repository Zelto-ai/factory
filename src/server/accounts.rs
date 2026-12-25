//! Browser identities are local to the project. Never persist a raw session in
//! the project definition, return a cookie to JavaScript or log a request body.
use super::*;
use axum::Extension;
use factory::auth::{Auth, User};
use serde::Deserialize;
use std::{collections::VecDeque, sync::Mutex, time::Instant};
use tokio::sync::Semaphore;

#[derive(Clone)]
pub(super) struct Accounts {
    auth: Option<Arc<Auth>>,
    cookie: String,
    attempts: Arc<Mutex<VecDeque<Instant>>>,
    passwords: Arc<Semaphore>,
}

fn reject(status: StatusCode, message: &str) -> ApiError {
    (status, Json(json!({"error":message})))
}

impl Accounts {
    pub(super) fn new(app: &Service, port: u16, local: bool) -> Result<Self, String> {
        let auth = app.auth()?;
        if local && auth.initialized()? {
            return Err(
                "This project already has accounts. Start it without --local-no-auth.".into(),
            );
        }
        if !local {
            auth.enable_wal()?;
        }
        Ok(Self {
            auth: (!local).then(|| Arc::new(auth)),
            cookie: format!("factory_session_{port}"),
            attempts: Default::default(),
            passwords: Arc::new(Semaphore::new(3)),
        })
    }

    fn token<'a>(&self, headers: &'a HeaderMap) -> &'a str {
        if let Some(bearer) = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
        {
            return bearer;
        }
        headers
            .get(header::COOKIE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| {
                s.split(';')
                    .filter_map(|pair| pair.trim().split_once('='))
                    .find(|(key, _)| *key == self.cookie)
                    .map(|(_, value)| value)
            })
            .unwrap_or_default()
    }

    fn lookup(&self, token: &str) -> Result<Option<User>, ApiError> {
        match &self.auth {
            None => Ok(Some(User {
                id: "local".into(),
                name: "Local operator".into(),
                email: String::new(),
                owner: true,
                picture: None,
                roles: Default::default(),
            })),
            Some(_) if token.is_empty() => Ok(None),
            Some(auth) => auth.user(token).map_err(|_| {
                reject(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Account storage unavailable.",
                )
            }),
        }
    }
    pub(super) fn mcp_scope(
        &self,
        headers: &HeaderMap,
    ) -> Result<factory::auth::McpScope, ApiError> {
        let denied = || {
            reject(
                StatusCode::UNAUTHORIZED,
                "Provide an active Factory MCP key.",
            )
        };
        let token = headers
            .get(header::AUTHORIZATION)
            .and_then(|h| h.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or_else(denied)?;
        self.auth
            .as_ref()
            .ok_or_else(denied)?
            .mcp_scope(token)
            .map_err(|_| {
                reject(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Account storage unavailable.",
                )
            })?
            .ok_or_else(denied)
    }
    pub(super) fn require(&self, headers: &HeaderMap) -> Result<User, ApiError> {
        self.lookup(self.token(headers))?
            .ok_or_else(|| reject(StatusCode::UNAUTHORIZED, "Sign in to use Factory."))
    }
    fn status(&self, token: &str) -> Result<Json<Value>, ApiError> {
        let initialized = match &self.auth {
            Some(auth) => auth.initialized().map_err(bad)?,
            None => true,
        };
        Ok(Json(
            json!({"initialized":initialized,"local":self.auth.is_none(),"user":self.lookup(token)?}),
        ))
    }
}

pub(super) async fn session(
    Extension(accounts): Extension<Accounts>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    accounts.status(accounts.token(&headers))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Credentials {
    action: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    token: String,
}

pub(super) async fn authenticate(
    Extension(accounts): Extension<Accounts>,
    headers: HeaderMap,
    body: Result<Json<Credentials>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(input) = body.map_err(|_| bad("Invalid sign-in request.".into()))?;
    let auth = accounts
        .auth
        .clone()
        .ok_or_else(|| bad("Accounts are disabled for this local test project.".into()))?;
    let token = if input.action == "logout" {
        auth.logout(accounts.token(&headers)).map_err(bad)?;
        String::new()
    } else {
        let limited = || {
            reject(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many attempts. Wait a minute and try again.",
            )
        };
        {
            let mut attempts = accounts.attempts.lock().map_err(|_| limited())?;
            attempts.retain(|at| at.elapsed() < Duration::from_secs(60));
            if attempts.len() >= 30 {
                return Err(limited());
            }
            attempts.push_back(Instant::now());
        }
        let permit = accounts
            .passwords
            .clone()
            .try_acquire_owned()
            .map_err(|_| limited())?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            match input.action.as_str() {
                "setup" => auth.setup(&input.name, &input.email, &input.password),
                "login" => auth.login(&input.email, &input.password),
                "accept" => auth.accept(&input.token, &input.name, &input.email, &input.password),
                _ => Err("Unknown account operation.".into()),
            }
        })
        .await
        .map_err(|_| reject(StatusCode::INTERNAL_SERVER_ERROR, "Unable to sign in."))?
        .map_err(bad)?
    };
    let age = if token.is_empty() {
        0
    } else {
        7 * 24 * 60 * 60
    };
    let cookie = format!(
        "{}={token}; HttpOnly; SameSite=Strict; Path=/api/v1; Max-Age={age}",
        accounts.cookie
    );
    Ok(([(header::SET_COOKIE, cookie)], accounts.status(&token)?).into_response())
}

pub(super) async fn picture(
    Extension(accounts): Extension<Accounts>,
    headers: HeaderMap,
    Path((workspace, target, revision)): Path<(String, String, String)>,
) -> Result<Response, ApiError> {
    let caller = accounts.require(&headers)?;
    let missing = || reject(StatusCode::NOT_FOUND, "Picture unavailable.");
    let auth = accounts.auth.as_ref().ok_or_else(missing)?;
    let png = auth
        .picture(&caller.id, &workspace, &target, &revision)
        .map_err(bad)?
        .ok_or_else(missing)?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::HeaderName::from_static("cross-origin-resource-policy"),
                "same-origin",
            ),
        ],
        png,
    )
        .into_response())
}
