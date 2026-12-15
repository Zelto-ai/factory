use serde_json::{Value, json};
use std::process::Command;

fn git(args: &[&str]) -> Result<String, String> {
    let output = Command::new("git")
        .env_remove("OPENROUTER_API_KEY")
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end()
        .to_owned())
}

pub fn status() -> Value {
    let Ok(branch) = git(&["rev-parse", "--abbrev-ref", "HEAD"]) else {
        return Value::Null;
    };
    let dirty = git(&["status", "--porcelain", "--", "factory.json"]).unwrap_or_default();
    let diff = if dirty.starts_with("??") {
        std::fs::read_to_string("factory.json").unwrap_or_default()
    } else {
        git(&[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "HEAD",
            "--",
            "factory.json",
        ])
        .unwrap_or_default()
    };
    let log = git(&["log", "-6", "--format=%h %s", "--", "factory.json"]).unwrap_or_default();
    json!({"branch":branch,"dirty":!dirty.is_empty(),"diff":diff,"log":log})
}

pub fn commit(message: &str) -> Result<(), String> {
    if message.trim().is_empty() {
        return Err("Enter a commit message.".into());
    }
    if !git(&["diff", "--cached", "--name-only", "--", "factory.json"])?.is_empty() {
        return Err("factory.json has staged changes. Resolve them in Git first.".into());
    }
    git(&["add", "--intent-to-add", "--", "factory.json"])?;
    git(&["commit", "--only", "-m", message, "--", "factory.json"])?;
    Ok(())
}
