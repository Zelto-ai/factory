//! Trusted UI handoffs. A model can suggest a local destination, never a URL,
//! credentials or an action to execute on navigation.
use super::Workspace;
use serde::Deserialize;
use serde_json::{Value, json};

pub(super) const GUIDE: &str = r#"
When a request needs private setup, an upload or interactive consent, return one local control instead of asking for secrets or claiming completion:
{"answer":"Open T3 settings to approve the connection.","changes":[{"op":"open","page":"t3"}]}
For remote MCP access to Factory from T3 Code or another client, use page remote_mcp. Only the owner can create or revoke keys there. Preview only and Save paused routines are limited to this workspace. For explicit requests to control the whole project remotely, explain that Full control grants owner access to ALL workspaces and the host, including runs, approvals and installations. The owner must select the permission and create the key privately. Key expiration defaults to 30 days. The owner can also choose 90 days, 1 year or Never. Keys set to Never remain active until revoked. Changing an existing lifetime requires a replacement key. Never request a token in chat or claim you created one. The reverse connection (Factory running T3 agents) uses page t3.
When Grok Bot should connect to, control or check Factory, open page grok_bot. The owner chooses scope and expiration, copies the generated setup prompt into Grok Bot, then provides the key only through the secure secret card. This page also shows discovery, last use and revocation. Never include a token, endpoint or key material in a chat action. Grok CLI as an agent provider is separate.
Pages: grok_bot, account_security (add or remove the signed-in person's passkeys, set up or turn off an authenticator app, replace recovery codes; never ask for a password, code or key), remote_mcp, codex (check installation and sign in with ChatGPT), t3, members (invitations), settings (logo upload), definition, updates, new_workspace, connect_agent (install MCP or skill), pi, cursor, hermes, orca, channels, board_sync, agent_settings. For board_sync include id of the channel. For agent_settings include agent id. For channels an optional board id focuses a conversation. Use the specific edit or command for supported changes instead of navigation. No URLs or credentials."#;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Control {
    op: String,
    page: String,
    id: Option<String>,
}

pub(super) fn parse(ws: &Workspace, raw: &str) -> Result<Option<(String, String)>, String> {
    let text = raw
        .trim()
        .trim_start_matches("```json")
        .trim_end_matches("```")
        .trim();
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return Ok(None);
    };
    if value["changes"][0]["op"] != "open" {
        return Ok(None);
    }
    if value["changes"].as_array().is_none_or(|ops| ops.len() != 1) {
        return Err("Open one setup screen at a time.".into());
    }
    let control: Control = serde_json::from_value(value["changes"][0].clone())
        .map_err(|_| "Invalid setup destination.")?;
    let id = control.id.as_deref().unwrap_or_default();
    match control.page.as_str() {
        "agent_settings" => {
            ws.agent(id)?;
        }
        "channels" if !id.is_empty() => {
            ws.board(id)?;
        }
        "board_sync" => {
            ws.board(id)?;
        }
        "account_security" | "grok_bot" | "remote_mcp" | "codex" | "t3" | "members"
        | "settings" | "definition" | "updates" | "new_workspace" | "connect_agent" | "pi"
        | "cursor" | "hermes" | "orca" | "channels"
            if id.is_empty() => {}
        _ => return Err("Unknown setup destination.".into()),
    }
    let answer = value["answer"]
        .as_str()
        .ok_or("Expected a setup explanation.")?;
    crate::engine::check_text(answer)?;
    Ok(Some((
        answer.into(),
        json!({"op":control.op,"page":control.page,"id":control.id}).to_string(),
    )))
}
