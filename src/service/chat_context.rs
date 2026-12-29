//! Extra evidence for an agent named in the owner's question. Never serialize
//! a full task, worker snapshot, connection, trigger payload or host environment.
use super::{Workspace, err};
use crate::model::Agent;
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};
use std::path::Path;

pub(super) fn asks_about_reasoning(text: &str) -> bool {
    let lower = text.to_lowercase();
    ["reasoning", "effort", "razonamiento", "esfuerzo"]
        .iter()
        .any(|word| lower.contains(word))
}

fn words(s: &str) -> String {
    format!(
        " {} ",
        s.split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    )
}

fn matches<'a>(ws: &'a Workspace, text: &str) -> Vec<&'a Agent> {
    let query = words(text.split("\n\nActive factory: ").next().unwrap_or(text));
    ws.agents()
        .filter(|a| {
            [&a.id, &a.name].iter().any(|label| {
                let phrase = words(label);
                !phrase.trim().is_empty() && query.contains(&phrase)
            })
        })
        .collect()
}

// Best effort for pasted secrets in free text. Host credentials are never read.
pub(super) fn excerpt(text: &str, max: usize) -> String {
    let mut out = String::new();
    let mut private_key = false;
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        if lower.contains("-----begin ") && lower.contains("private key") {
            private_key = true;
        }
        let sensitive = private_key
            || [
                "bearer ",
                "authorization:",
                "cookie:",
                "password=",
                "password:",
                "api_key",
                "api-key",
                "apikey",
                "api key:",
                "token=",
                "token:",
                "secret=",
                "secret:",
                "ghp_",
                "github_pat_",
                "xoxb-",
                "xoxp-",
                "-----end ",
            ]
            .iter()
            .any(|p| lower.contains(p))
            || lower
                .split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
                .any(|token| token.starts_with("sk-") && token.len() > 12)
            || lower
                .split_whitespace()
                .any(|word| word.contains("://") && (word.contains('@') || word.contains('?')));
        if private_key && lower.contains("-----end ") {
            private_key = false;
        }
        let part = if sensitive { "[redacted]" } else { line };
        if !out.is_empty() {
            out.push('\n');
        }
        if out.len() + part.len() > max {
            let n = part.floor_char_boundary(max.saturating_sub(out.len()));
            out.push_str(&part[..n]);
            out.push_str("… [truncated]");
            break;
        }
        out.push_str(part);
    }
    out
}

pub(super) fn evidence(
    path: &Path,
    ws: &Workspace,
    request: &str,
    history: &[Value],
) -> Result<Value, String> {
    let mut agents = matches(ws, request);
    if agents.is_empty() {
        agents = history
            .iter()
            .rev()
            .take(3)
            .filter_map(|t| t["user"].as_str())
            .map(|s| matches(ws, s))
            .find(|m| !m.is_empty())
            .unwrap_or_default();
    }
    if agents.is_empty() {
        return Ok(json!({"agents":[]}));
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    let mut query = db
        .prepare(
            "SELECT id,status,board,json_extract(data,'$.updated'),
         substr(json_extract(data,'$.output'),1,4096),substr(json_extract(data,'$.error'),1,2048)
         FROM factory_tasks WHERE workspace=?1 AND agent=?2
         ORDER BY json_extract(data,'$.updated') DESC,rowid DESC LIMIT 5",
        )
        .map_err(err)?;
    let mut rows = vec![];
    let mut bytes = 0;
    for a in agents.iter().take(4) {
        let runs=query.query_map(params![ws.id,a.id],|r|{
            let updated=r.get::<_,Option<i64>>(3)?.and_then(|s|chrono::DateTime::from_timestamp(s,0)).map(|t|t.to_rfc3339());
            Ok(json!({"id":r.get::<_,String>(0)?,"status":r.get::<_,String>(1)?,"board":r.get::<_,String>(2)?,
                "updated":updated,"output":excerpt(r.get::<_,Option<String>>(4)?.as_deref().unwrap_or(""),1200),
                "error":excerpt(r.get::<_,Option<String>>(5)?.as_deref().unwrap_or(""),600)}))
        }).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
        let row = json!({"id":a.id,"name":excerpt(&a.name,128),"enabled":a.enabled,
            "provider":excerpt(&a.provider,128),"model":excerpt(&a.model,256),"reasoningEffort":a.reasoning_effort,"repo":excerpt(&a.repo,256),
            "environment":excerpt(&a.environment,256),"runtimeMode":a.runtime_mode,"autoSettle":a.auto_settle,
            "instructions":excerpt(&a.instructions,8000),"recentRuns":runs});
        bytes += row.to_string().len();
        if bytes > 64000 {
            break;
        }
        rows.push(row);
    }
    Ok(json!({"truncated":rows.len()<agents.len(),"agents":rows}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_agent_evidence_for_question_and_followup() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("factory.yaml");
        std::fs::write(&file, include_bytes!("../../factory.yaml")).unwrap();
        let svc = crate::service::Service::open(&file).unwrap();
        let mut ws = svc.config().unwrap().workspaces.remove(0);
        let a = &mut ws.factories[0].agents[0];
        a.name = "LinkedIn invite slot".into();
        a.instructions = "Run the invite routine once.\nAuthorization: Bearer SECRET".into();
        let path = svc.directory.join("tasks.sqlite3");
        let db = Connection::open(&path).unwrap();
        for i in 0..8 {
            let data = json!({"id":format!("id{i}"),"workspace":if i==7{"other"}else{"studio"},"agent":if i==6{"developer"}else{"writer"},"version":1,"board":"","status":"completed","updated":i,"input":"SECRET","output":if i>=6{"SECRET"}else{"RESULT skipped_campaign_stopped"}});
            db.execute(
                "INSERT INTO factory_tasks(data) VALUES(?1)",
                [data.to_string()],
            )
            .unwrap();
        }
        let question = "what does the linkedin invite slot agent does?";
        let v = evidence(&path, &ws, question, &[]).unwrap();
        assert_eq!(v["agents"][0]["recentRuns"].as_array().unwrap().len(), 5);
        assert_eq!(v["agents"][0]["recentRuns"][0]["id"], "id5");
        assert!(v.to_string().contains("Run the invite routine once."));
        assert!(v.to_string().contains("skipped_campaign_stopped"));
        assert!(!v.to_string().contains("SECRET"));
        assert_eq!(
            evidence(
                &path,
                &ws,
                "what happened last time?",
                &[json!({"user":question})]
            )
            .unwrap(),
            v
        );
        assert_eq!(
            evidence(&path, &ws, "Build a workflow", &[]).unwrap()["agents"],
            json!([])
        );
    }
}
