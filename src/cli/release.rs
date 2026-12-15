//! Wait for an update the running server performs, then describe the result.
use super::{Output, display_text};
use factory::service::{Action, Service, update::Request};
use serde_json::Value;
use std::{
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};

fn read(config: &Path, request: Request) -> Result<Value, String> {
    Service::execute_at(config, Action::Update { request })
}

fn describe(status: &Value) -> String {
    let text = |key: &str| display_text(status[key].as_str().unwrap_or_default());
    if let Some(version) = status["installed"].as_str() {
        return format!(
            "Installed Factory {}. Running servers switch to it at their next check, or run factory update in their project.",
            display_text(version)
        );
    }
    let mut lines = vec![format!(
        "Factory {} · updates {}",
        text("version"),
        text("mode")
    )];
    if status["available"] == true {
        lines.push(format!("Factory {} is available.", text("latest")));
        if !text("notes").is_empty() {
            lines.push(text("notes"));
        }
    } else if status["checkedAt"].is_i64() {
        lines.push("This is the latest release.".into());
    }
    if !text("message").is_empty() {
        lines.push(text("message"));
    }
    let last = &status["last"];
    if last["ok"] == false {
        lines.push(format!(
            "Factory {} was not kept. {}",
            display_text(last["to"].as_str().unwrap_or_default()),
            display_text(last["error"].as_str().unwrap_or_default())
        ));
    }
    lines.join("\n")
}

pub(super) fn execute(config: &Path, request: Request) -> Output {
    let install = matches!(request, Request::Install {});
    let mut status = read(config, request)?;
    if !install || status["available"] != true || status["installed"].is_string() {
        let plain = describe(&status);
        return Ok((status, plain));
    }
    let target = status["latest"].clone();
    let mut message = Value::Null;
    let mut unreachable: Option<Instant> = None;
    loop {
        if status["version"] == target {
            let plain = format!(
                "Updated to Factory {}.",
                display_text(target.as_str().unwrap())
            );
            return Ok((status, plain));
        }
        if status["last"]["ok"] == false && status["last"]["to"] == target {
            return Err(describe(&status));
        }
        if status["state"] == "failed" {
            return Err(status["message"]
                .as_str()
                .unwrap_or("The update failed.")
                .into());
        }
        if status["message"] != message {
            message = status["message"].clone();
            eprintln!("{}", display_text(message.as_str().unwrap_or_default()));
        }
        sleep(Duration::from_millis(500));
        // The server is briefly absent while it restarts.
        match read(config, Request::Status {}) {
            Ok(next) if next["supported"].is_boolean() => {
                unreachable = None;
                status = next;
            }
            _ if unreachable.get_or_insert_with(Instant::now).elapsed()
                > Duration::from_secs(60) =>
            {
                return Err("The server did not return after the update. Check its log.".into());
            }
            _ => {}
        }
    }
}
