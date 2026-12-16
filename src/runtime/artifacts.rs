//! Artifacts are references. Reading a task never contacts a remote host.
use super::Result;
use reqwest::Url;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Artifact {
    pub url: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
}

fn parse(raw: &str) -> Option<Url> {
    if raw.len() > 2048
        || !raw.starts_with("https://")
        || raw.contains(['\\', '<', '>', '"'])
        || raw.contains(char::is_whitespace)
    {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    (url.has_host() && url.username().is_empty() && url.password().is_none()).then_some(url)
}

fn identify(url: &Url) -> Option<&'static str> {
    let host = url.host_str()?;
    let parts: Vec<_> = url.path_segments()?.collect();
    let ext = url
        .path()
        .rsplit_once('.')
        .map(|(_, s)| s.to_ascii_lowercase())
        .unwrap_or_default();
    let domain =
        |name: &str| host == name || host.strip_suffix(name).is_some_and(|p| p.ends_with('.'));
    match parts.as_slice() {
        [owner, repo, "pull", n, ..]
            if host == "github.com"
                && url.port().is_none()
                && !owner.is_empty()
                && !repo.is_empty()
                && n.parse::<u64>().is_ok_and(|n| n > 0) =>
        {
            Some("pull_request")
        }
        [_, "issue", id, ..] if host == "linear.app" && !id.is_empty() => Some("linear_issue"),
        _ if domain("vercel.app") || domain("netlify.app") || domain("pages.dev") => {
            Some("deployment")
        }
        _ if matches!(
            ext.as_str(),
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "svg"
        ) =>
        {
            Some("image")
        }
        _ if domain("docs.google.com")
            || domain("notion.so")
            || domain("notion.site")
            || matches!(
                ext.as_str(),
                "pdf" | "doc" | "docx" | "pptx" | "xlsx" | "md"
            ) =>
        {
            Some("document")
        }
        _ if matches!(
            ext.as_str(),
            "zip" | "csv" | "json" | "tar" | "gz" | "mp4" | "mov" | "txt" | "mp3"
        ) =>
        {
            Some("file")
        }
        _ => None,
    }
}

const MAX: usize = 16;
pub(super) fn collect(mut items: Vec<Artifact>, text: &str) -> Result<Vec<Artifact>> {
    if items.len() > MAX {
        return Err("Attach up to 16 artifacts per message.".into());
    }
    for item in &mut items {
        let url = parse(&item.url)
            .ok_or("Artifacts require an HTTPS URL without credentials, up to 2048 bytes.")?;
        if item.title.len() > 240 || item.title.contains(char::is_control) {
            return Err("Use a single-line artifact title up to 240 bytes.".into());
        }
        let detected = identify(&url);
        // Providers sometimes attach PRs as generic documents. Trust the verified URL.
        if detected == Some("pull_request") && matches!(item.kind.as_str(), "document" | "link") {
            item.kind = "pull_request".into();
        }
        if item.kind.is_empty() {
            item.kind = detected.unwrap_or("link").into()
        }
        if !matches!(
            item.kind.as_str(),
            "document" | "deployment" | "image" | "file" | "link"
        ) && detected != Some(item.kind.as_str())
        {
            return Err("Unsupported artifact kind or mismatched tracker URL.".into());
        }
    }
    let mut seen = std::collections::HashSet::new();
    items.retain(|a| seen.insert(a.url.clone()));
    for (start, _) in text.match_indices("https://") {
        if items.len() >= MAX {
            break;
        }
        let tail = &text[start..];
        let end = tail
            .bytes()
            .take(2049)
            .position(|b| b.is_ascii_whitespace() || b"<>\"'`)]}".contains(&b))
            .unwrap_or(tail.len());
        if end > 2048 {
            continue;
        }
        let raw = tail[..end].trim_end_matches(['.', ',', ';', ':', '!', '?']);
        if let Some(url) = parse(raw)
            && let Some(kind) = identify(&url)
            && seen.insert(raw.to_owned())
        {
            items.push(Artifact {
                url: raw.into(),
                kind: kind.into(),
                title: String::new(),
            });
        }
    }
    Ok(items)
}

pub(crate) fn detect(text: &str) -> Vec<Artifact> {
    collect(vec![], text).unwrap_or_default()
}

pub(super) fn broadcast(output: String) -> Result<(String, Vec<Artifact>)> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Report {
        summary: String,
        artifacts: Vec<Artifact>,
    }
    let value = output.trim();
    let value = value
        .strip_prefix("```json")
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(value)
        .trim();
    if value.starts_with('{')
        && let Ok(serde_json::Value::Object(obj)) = serde_json::from_str(value)
        && obj.contains_key("summary")
        && obj.contains_key("artifacts")
    {
        let report: Report = serde_json::from_value(obj.into())
            .map_err(|_| "Expected a summary and an artifacts array of URL references.")?;
        super::check_text(&report.summary)?;
        let artifacts = collect(report.artifacts, &report.summary)?;
        return Ok((report.summary, artifacts));
    }
    let artifacts = detect(&output);
    Ok((output, artifacts))
}
