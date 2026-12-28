//! Browser identities are local to the project. Never persist a raw session in
//! the project definition, return a cookie to JavaScript or log a request body.
use super::*;
use axum::Extension;
use factory::auth::{Assertion, Auth, User, needs_code};
use serde::Deserialize;
use std::{collections::VecDeque, sync::Mutex, time::Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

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

fn limited() -> ApiError {
    reject(
        StatusCode::TOO_MANY_REQUESTS,
        "Too many attempts. Wait a minute and try again.",
    )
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
            auth.set_port(port)?;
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
    /// Bound password hashing and guesses across sign-in and account changes.
    fn attempt(&self) -> Result<(), ApiError> {
        let mut attempts = self.attempts.lock().map_err(|_| limited())?;
        attempts.retain(|at| at.elapsed() < Duration::from_secs(60));
        if attempts.len() >= 30 {
            return Err(limited());
        }
        attempts.push_back(Instant::now());
        Ok(())
    }
    pub(super) fn password_attempt(&self) -> Result<OwnedSemaphorePermit, ApiError> {
        self.attempt()?;
        self.passwords
            .clone()
            .try_acquire_owned()
            .map_err(|_| limited())
    }
    fn status(&self, token: &str) -> Result<Json<Value>, ApiError> {
        let (initialized, passkeys, origin) = match &self.auth {
            Some(auth) => (
                auth.initialized().map_err(bad)?,
                auth.has_passkeys().map_err(bad)?,
                auth.passkey_address().map_err(bad)?,
            ),
            None => (true, false, None),
        };
        Ok(Json(json!({
            "initialized": initialized,
            "local": self.auth.is_none(),
            "passkeys": passkeys,
            "passkeyOrigin": origin,
            "user": self.lookup(token)?,
        })))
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
    #[serde(default)]
    code: String,
    credential: Option<Assertion>,
    origin: Option<String>,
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
    } else if input.action == "passkey_options" {
        // Only a challenge. The caller's session and cookie stay as they are.
        accounts.attempt()?;
        let options = auth.passkey_login_options(input.origin.as_deref());
        return Ok(Json(options.map_err(bad)?).into_response());
    } else {
        let permit = accounts.password_attempt()?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let Credentials {
                name,
                email,
                password,
                token,
                code,
                credential,
                action,
                ..
            } = &input;
            match action.as_str() {
                "setup" => auth.setup(name, email, password),
                "login" => auth.login_with_code(email, password, code),
                "accept" => auth.accept_with_code(token, name, email, password, code),
                "passkey" => auth
                    .login_with_passkey(credential.as_ref().ok_or("Supply the passkey response.")?),
                _ => Err("Unknown account operation.".into()),
            }
        })
        .await
        .map_err(|_| reject(StatusCode::INTERNAL_SERVER_ERROR, "Unable to sign in."))?
        .map_err(|error| {
            let code_required = needs_code(&error);
            let (status, Json(mut body)) = bad(error);
            if code_required {
                body["code_required"] = json!(true);
            }
            (status, Json(body))
        })?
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
