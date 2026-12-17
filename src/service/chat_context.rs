//! Scoped settings for agent reviews and run evidence for named agents. Never serialize
//! a full task, worker snapshot, connection, trigger payload or host environment.
use super::{Workspace, err};
use crate::model::Agent;
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};
use std::path::Path;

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

fn canvas(text: &str) -> Option<&str> {
    let scope = text.split_once("\n\nActive factory: ")?.1;
    scope
        .split_once(". ")
        .map(|(id, _)| id)
        .or_else(|| scope.strip_suffix('.'))
}

fn matches<'a>(ws: &'a Workspace, text: &str, scope: Option<&str>) -> (Vec<&'a Agent>, bool) {
    let query = words(text.split("\n\nActive factory: ").next().unwrap_or(text));
    let mentions = |label: &str| {
        let phrase = words(label);
        !phrase.trim().is_empty() && query.contains(&phrase)
    };
    let across = [
        "all factories",
        "across factories",
        "entire workspace",
        "all workspace agents",
    ]
    .iter()
    .any(|s| mentions(s));
    let active = canvas(text).or(scope);
    let candidates = ws
        .factories
        .iter()
        .filter(|f| across || active.is_none_or(|id| f.id == id))
        .flat_map(|f| &f.agents);
    let named: Vec<_> = candidates
        .clone()
        .filter(|a| mentions(&a.id) || mentions(&a.name))
        .collect();
    let collective = [
        "agents",
        "workers",
        "every worker",
        "each worker",
        "each agent",
        "every agent",
        "agentes",
        "cada agente",
    ]
    .iter()
    .any(|s| mentions(s));
    let inputs = [
        "input",
        "inputs",
        "instructions",
        "instruction",
        "prompts",
        "prompt",
        "schedules",
        "schedule",
        "instrucciones",
        "horarios",
    ]
    .iter()
    .any(|s| mentions(s));
    let audit = [
        "review",
        "check",
        "audit",
        "what do",
        "what does",
        "how do",
        "revisar",
        "revisa",
        "que hacen",
        "qué hacen",
    ]
    .iter()
    .any(|s| mentions(s));
    // Behavior requests often describe the desired outcome without saying
    // "instructions". Keep appearance-only requests free of private briefs.
    let appearance = [
        "icons", "icon", "avatars", "avatar", "colors", "faces", "iconos", "colores",
    ]
    .iter()
    .any(|s| mentions(s));
    if (collective && (!appearance || inputs || audit))
        || (named.is_empty() && inputs && active.is_some())
    {
        return (candidates.collect(), true);
    }
    (named, false)
}

fn settings(a: &Agent, limit: usize) -> Value {
    let schedules: Vec<_> = a
        .triggers
        .iter()
        .filter(|t| t.kind == "schedule")
        .map(|t| {
            json!({"id":t.id,"enabled":t.enabled,"cron":t.cron,"timezone":t.timezone,
            "task":excerpt(t.scheduled_input(),limit.min(4000))})
        })
        .collect();
    json!({"id":a.id,"name":excerpt(&a.name,128),"enabled":a.enabled,
        "provider":excerpt(&a.provider,128),"model":excerpt(&a.model,256),"repo":excerpt(&a.repo,256),
        "environment":excerpt(&a.environment,256),"runtimeMode":a.runtime_mode,"autoSettle":a.auto_settle,
        "effort":a.effort,"persistentSession":a.persistent_session,"useMcp":a.use_mcp,
        "instructions":excerpt(&a.instructions,limit),"schedules":schedules})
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
    let (mut agents, mut collective) = matches(ws, request, None);
    if agents.is_empty() {
        for previous in history
            .iter()
            .rev()
            .take(3)
            .filter_map(|t| t["user"].as_str())
        {
            if canvas(request).is_some()
                && canvas(previous).is_some()
                && canvas(request) != canvas(previous)
            {
                continue;
            }
            (agents, collective) = matches(ws, previous, canvas(request));
            if !agents.is_empty() {
                break;
            }
        }
    }
    if agents.is_empty() {
        return Ok(json!({"agents":[]}));
    }
    // Keep every agent's brief ahead of run history. Shrink long instructions
    // together so an early agent cannot consume the whole review budget.
    let mut rows = vec![];
    let mut bytes;
    let mut limit = 16000;
    loop {
        rows.clear();
        bytes = 0;
        for a in agents.iter().take(64) {
            let row = settings(a, limit);
            let size = row.to_string().len() + 1;
            if bytes + size > 64000 {
                break;
            }
            bytes += size;
            rows.push(row);
        }
        if rows.len() == agents.len().min(64) || limit <= 250 {
            break;
        }
        limit /= 2;
    }
    let truncated =
        rows.len() < agents.len() || rows.iter().any(|r| r.to_string().contains("… [truncated]"));
    if collective {
        return Ok(json!({"truncated":truncated,"agents":rows}));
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
    for (a, row) in agents.iter().zip(&mut rows).take(4) {
        let runs=query.query_map(params![ws.id,a.id],|r|{
            let updated=r.get::<_,Option<i64>>(3)?.and_then(|s|chrono::DateTime::from_timestamp(s,0)).map(|t|t.to_rfc3339());
            Ok(json!({"id":r.get::<_,String>(0)?,"status":r.get::<_,String>(1)?,"board":r.get::<_,String>(2)?,
                "updated":updated,"output":excerpt(r.get::<_,Option<String>>(4)?.as_deref().unwrap_or(""),1200),
                "error":excerpt(r.get::<_,Option<String>>(5)?.as_deref().unwrap_or(""),600)}))
        }).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
        let mut history = Vec::new();
        for run in runs {
            let cost = run.to_string().len() + 1;
            if bytes + cost > 64000 {
                break;
            }
            bytes += cost;
            history.push(run);
        }
        row["recentRuns"] = json!(history);
    }
    Ok(json!({"truncated":truncated,"agents":rows}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canvas_audit_keeps_the_fifth_schedule_and_scopes_followups() {
        let mut ws = crate::model::Config::parse(include_bytes!("../../factory.yaml"))
            .unwrap()
            .workspaces
            .remove(0);
        let template = ws.factories[0].agents[0].clone();
        ws.factories[0].agents = (0..5)
            .map(|i| {
                let mut a = template.clone();
                a.id = format!("worker-{i}");
                a.instructions = format!("{}\nSunday is retry only.", "a".repeat(9300));
                a.triggers[0].task = format!("Review week {i}\nAuthorization: Bearer NEVER_SEND");
                a.triggers[1].secret_env = "NEVER_SEND".into();
                a
            })
            .collect();
        let path = Path::new("unused");
        let request = "check the input we have on the agents, make sure they have sense, example the agenda on dosen't has that much sense\n\nActive factory: support. Work on this factory.";
        let v = evidence(path, &ws, request, &[]).unwrap();
        assert_eq!(v["agents"].as_array().unwrap().len(), 5);
        for prompt in [
            "Make so all the agents, merge their own PRs",
            "Have every agent write a report",
            "Que todos los agentes hagan merge",
        ] {
            let text = format!("{prompt}\n\nActive factory: support. Work on this factory.");
            assert_eq!(evidence(path, &ws, &text, &[]).unwrap(), v);
        }
        assert_eq!(v["truncated"], false);
        let last = &v["agents"][4];
        assert!(
            last["instructions"]
                .as_str()
                .unwrap()
                .ends_with("Sunday is retry only.")
        );
        assert_eq!(last["schedules"][0]["task"], "Review week 4\n[redacted]");
        assert_eq!(last["schedules"].as_array().unwrap().len(), 1);
        assert!(!v.to_string().contains("NEVER_SEND"));
        assert_eq!(
            evidence(path, &ws, "Why on Sunday?", &[json!({"user":request})]).unwrap(),
            v
        );
        assert_eq!(
            evidence(
                path,
                &ws,
                "Change the icons of all agents\n\nActive factory: support.",
                &[]
            )
            .unwrap()["agents"],
            json!([])
        );
        for agent in &mut ws.factories[0].agents {
            agent.instructions = "a".repeat(18000);
            agent.triggers[0].task.clear();
        }
        let v = evidence(path, &ws, request, &[]).unwrap();
        assert_eq!(v["truncated"], true);
        assert_eq!(v["agents"][4]["schedules"][0]["task"], "Scheduled run");
        assert!(v.to_string().len() < 64000);
    }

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
