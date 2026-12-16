//! The worker owns the key and API destination. Only model IDs enter project data.
use super::{
    CANCELLED, INVALID_EFFORT, LIMIT, PROBE, TOO_LONG, TURN, agents::valid_model, cancelled,
};
use reqwest::{Client, Response, StatusCode, redirect::Policy};
use serde_json::{Value, json};
use std::{
    env,
    sync::{Mutex, atomic::AtomicBool},
    time::{Duration, Instant},
};

const MODELS: &str = "https://openrouter.ai/api/v1/models";
const CHAT: &str = "https://openrouter.ai/api/v1/chat/completions";
const SETUP: &str = "Set OPENROUTER_API_KEY on the Factory host or store the key in ~/.config/zelto-factory/openrouter.key with owner-only permissions.";
const FAILED: &str =
    "OpenRouter did not return a complete text response. Check the model and connection.";
const INVALID: &str = "Choose an OpenRouter model listed on this host.";
const CATALOG: &str = "Could not load OpenRouter models. Check connectivity or set FACTORY_OPENROUTER_MODELS on the host.";
static CACHE: Mutex<Option<(Instant, Vec<String>)>> = Mutex::new(None);

fn key() -> Result<String, String> {
    if env::var_os("FACTORY_OPENROUTER").is_none_or(|v| v != "1") {
        return Err(
            "Set FACTORY_OPENROUTER=1 and configure the API key on the Factory host.".into(),
        );
    }
    let raw = match env::var("OPENROUTER_API_KEY") {
        Ok(key) => key,
        Err(env::VarError::NotPresent) => {
            let path = env::home_dir()
                .ok_or(SETUP)?
                .join(".config/zelto-factory/openrouter.key");
            let meta = path.symlink_metadata().map_err(|_| SETUP)?;
            if !meta.is_file() || meta.len() > 4096 {
                return Err(SETUP.into());
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.permissions().mode() & 0o077 != 0 {
                    return Err(SETUP.into());
                }
            }
            std::fs::read_to_string(path).map_err(|_| SETUP)?
        }
        Err(_) => return Err(SETUP.into()),
    };
    let token = raw.trim();
    if token.is_empty() || token.len() > 4096 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(SETUP.into());
    }
    Ok(token.into())
}

fn client() -> Result<Client, String> {
    Client::builder()
        .https_only(true)
        .redirect(Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .timeout(TURN)
        .build()
        .map_err(|_| FAILED.into())
}

pub(super) async fn read_json(mut response: Response, limit: usize) -> Result<Value, String> {
    if !response.status().is_success() {
        return Err(match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                "OpenRouter denied access. Check the API key and model permissions on the host."
            }
            StatusCode::PAYMENT_REQUIRED => "Check the credit balance on the OpenRouter account.",
            StatusCode::TOO_MANY_REQUESTS => "OpenRouter rate limit reached. Try again later.",
            _ => FAILED,
        }
        .into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| FAILED)? {
        if body.len() + chunk.len() > limit {
            return Err(TOO_LONG.into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| FAILED.into())
}

pub(super) fn model_id(id: &str) -> bool {
    valid_model(id)
        && id
            .split_once('/')
            .is_some_and(|(_, name)| !name.is_empty() && !name.ends_with(":batch"))
}

fn configured(list: &str) -> Result<Vec<String>, String> {
    let mut ids = Vec::new();
    for id in list.split(',').map(str::trim) {
        if !model_id(id) || ids.len() >= 1024 {
            return Err("Check the model IDs in FACTORY_OPENROUTER_MODELS.".into());
        }
        if !ids.iter().any(|m| m == id) {
            ids.push(id.to_owned());
        }
    }
    Ok(ids)
}

fn catalog(data: &Value) -> Result<Vec<String>, String> {
    let mut ids = Vec::new();
    for row in data["data"].as_array().ok_or(CATALOG)? {
        let text = |key: &str| {
            row["architecture"][key]
                .as_array()
                .is_some_and(|items| items.iter().any(|v| v == "text"))
        };
        if text("input_modalities")
            && text("output_modalities")
            && let Some(id) = row["id"].as_str().filter(|id| model_id(id))
        {
            ids.push(id.to_owned());
        }
    }
    ids.sort_unstable();
    ids.dedup();
    ids.sort_by_key(|id| match id.as_str() {
        "openrouter/auto" => 0,
        "openrouter/free" => 1,
        _ => 2,
    });
    ids.truncate(1024);
    if ids.is_empty() {
        return Err(CATALOG.into());
    }
    Ok(ids)
}

pub(super) async fn models() -> Result<Vec<String>, String> {
    match env::var("FACTORY_OPENROUTER_MODELS") {
        Ok(list) => return configured(&list),
        Err(env::VarError::NotUnicode(_)) => return Err(INVALID.into()),
        Err(env::VarError::NotPresent) => (),
    }
    if let Ok(cache) = CACHE.lock()
        && let Some((at, ids)) = cache.as_ref()
        && at.elapsed() < Duration::from_secs(300)
    {
        return Ok(ids.clone());
    }
    // The public catalog needs no credentials. Never cache keys, prompts or replies.
    let response = client()?
        .get(MODELS)
        .timeout(PROBE)
        .send()
        .await
        .map_err(|_| CATALOG)?;
    let ids = catalog(
        &read_json(response, 4 * 1024 * 1024)
            .await
            .map_err(|_| CATALOG)?,
    )?;
    if let Ok(mut cache) = CACHE.lock() {
        *cache = Some((Instant::now(), ids.clone()));
    }
    Ok(ids)
}

pub(super) async fn discover() -> Value {
    let result = async {
        key()?;
        models().await
    }
    .await;
    match result {
        Ok(ids) => json!({"id":"openrouter","name":"OpenRouter","models":ids,"available":true,
            "detail":"Requests go to OpenRouter and the selected provider. Usage may spend API credits."}),
        Err(error) => {
            json!({"id":"openrouter","name":"OpenRouter","models":[],"available":false,"detail":error})
        }
    }
}

pub(super) async fn check(model: &str, effort: Option<&str>) -> Result<(), String> {
    if effort.is_some() {
        return Err(INVALID_EFFORT.into());
    }
    if !model_id(model) {
        return Err(INVALID.into());
    }
    key()?;
    if !models().await?.iter().any(|m| m == model) {
        return Err(INVALID.into());
    }
    Ok(())
}

fn answer(data: &Value) -> Result<String, String> {
    let choice = &data["choices"][0];
    let msg = &choice["message"];
    if !data["error"].is_null()
        || !choice["error"].is_null()
        || choice["finish_reason"] != "stop"
        || msg["role"] != "assistant"
        || !msg["refusal"].is_null()
        || msg["tool_calls"].as_array().is_some_and(|a| !a.is_empty())
    {
        return Err(FAILED.into());
    }
    msg["content"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| FAILED.into())
}

fn request(client: &Client, token: &str, model: &str, prompt: &str) -> reqwest::RequestBuilder {
    client.post(CHAT).bearer_auth(token).json(&json!({
        "model":model, "messages":[{"role":"user","content":prompt}], "stream":false
    }))
}

pub(super) async fn reply(
    model: &str,
    effort: Option<&str>,
    prompt: &str,
    cancel: &AtomicBool,
) -> Result<String, String> {
    let send = async {
        check(model, effort).await?;
        let response = request(&client()?, &key()?, model, prompt)
            .send()
            .await
            .map_err(|_| FAILED)?;
        answer(&read_json(response, 8 * LIMIT).await?)
    };
    tokio::select! {
        biased;
        _ = cancelled(cancel) => Err(CANCELLED.into()),
        result = send => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, http::HeaderMap, routing::post};

    #[test]
    fn catalog_excludes_non_text_and_batch_models_and_never_returns_metadata() {
        let mut rows = vec![];
        for id in [
            "org/a",
            "org/a:batch",
            "openrouter/auto",
            "openrouter/free",
            "org/a",
            "bad",
            "../org/x",
        ] {
            rows.push(json!({"id":id,"description":"private","architecture":{
                "input_modalities":["text"],"output_modalities":["text","image"]}}));
        }
        rows.push(json!({"id":"org/image","architecture":{
                "input_modalities":["text"],"output_modalities":["image"]}}));
        assert_eq!(
            catalog(&json!({"data":rows})).unwrap(),
            ["openrouter/auto", "openrouter/free", "org/a"]
        );
        assert_eq!(
            configured("example/a, org/b:free,example/a").unwrap(),
            ["example/a", "org/b:free"]
        );
        for list in [
            "",
            "default",
            "x/y,",
            "org/../x",
            "--bad/model",
            "org/model\ninvalid",
        ] {
            assert!(configured(list).is_err());
        }
    }

    #[tokio::test]
    async fn chat_request_uses_fixed_url_and_only_assistant_text_is_returned() {
        let model = "example/fixture";
        let prompt = "test\n\"unicode ñ\"";
        let mut req = request(&client().unwrap(), "fixture", model, prompt)
            .build()
            .unwrap();
        assert_eq!(req.url().as_str(), CHAT);
        assert_eq!(req.method(), reqwest::Method::POST);
        let app=Router::new().route("/reply",post(|headers:HeaderMap,Json(body):Json<Value>|async move{
            assert_eq!(headers["authorization"],"Bearer fixture");
            assert_eq!(body,json!({"model":"example/fixture","messages":[{"role":"user","content":"test\n\"unicode ñ\""}],"stream":false}));
            Json(json!({"choices":[{"finish_reason":"stop","message":{"role":"assistant","reasoning":"private","content":"Finished"}}]}))
        }));
        // Only this test rewrites the request destination. Production forbids HTTP.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        *req.url_mut() = format!("http://{}/reply", listener.local_addr().unwrap())
            .parse()
            .unwrap();
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let response = Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .execute(req)
            .await
            .unwrap();
        assert_eq!(
            answer(&read_json(response, 4096).await.unwrap()).unwrap(),
            "Finished"
        );
        task.abort();
    }

    #[tokio::test]
    async fn reject_partial_tool_and_error_responses_and_respect_cancellation() {
        let success = json!({"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"private"}}]});
        for reason in ["length", "content_filter", "error", "tool_calls"] {
            let mut body = success.clone();
            body["choices"][0]["finish_reason"] = json!(reason);
            assert_eq!(answer(&body).unwrap_err(), FAILED);
        }
        let mut body = success.clone();
        body["error"] = json!({"message":"private"});
        assert_eq!(answer(&body).unwrap_err(), FAILED);
        let mut body = success;
        body["choices"][0]["message"]["tool_calls"] = json!([{"name":"private"}]);
        assert_eq!(answer(&body).unwrap_err(), FAILED);
        assert_eq!(
            reply("example/test", None, "private", &AtomicBool::new(true))
                .await
                .unwrap_err(),
            CANCELLED
        );
        assert_eq!(
            check("example/test", Some("high")).await.unwrap_err(),
            INVALID_EFFORT
        );
    }
}
