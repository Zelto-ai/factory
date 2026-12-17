//! Reviewed definition edits. No credential lookup, worker launch, or implicit grants.
use crate::model::{Factory, RuntimeMode, Trigger, Workspace};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashSet;

const FACES: [&str; 8] = [
    "gable", "shift", "ridge", "pip", "forge", "bud", "scout", "tuck",
];
const MINT: &str = "#86f8cf";

pub(crate) const GUIDE: &str = r##"Use these operations only for requested edits. Agent IDs and trigger IDs are workspace-wide. These operations require review, including for protected agents.
{"op":"clone_agent","id":"writer","newId":"writer-copy","name":"Writer copy"}
Clones are independent in the same factory. They inherit settings and appearance, start disabled, have new paused trigger IDs and no wires or grants. Optional x and y must be supplied together.
{"op":"set_agent_avatar","id":"writer","icon":"ridge","color":"#c0acff"}
Set either or both fields, or reset:true for mint Gable. Icons: gable, shift, ridge, pip, forge, bud, scout, tuck.
For "make all agent icons different", return one set_agent_avatar per agent on the requested canvas, even when protected. Use design.agents.agents for current faces. Pick a different built-in face for each agent, changing their old faces where possible. Omit color to preserve it. Never substitute emojis. Above eight agents, explain the limit and offer distinct face and color combinations.
{"op":"configure_agent","id":"writer","enabled":false,"autoSettle":true}
{"op":"configure_agent","id":"writer","appendInstructions":"Merge your own PRs only after required checks and repository approvals pass."}
For behavior changes read agentEvidence.agents[].instructions, even for protected agents. For an additional rule use appendInstructions with only the new text, once per applicable agent, even if existing text is truncated or redacted. Preserve existing work, schedules and permissions. For "all agents" cover every agent of the active factory unless explicitly asked across factories. Do not ask users to paste supplied instructions. To revise existing text use instructions with the entire updated brief only when the original is complete and unredacted. Never combine both fields.
Patch only requested fields: name, instructions, appendInstructions, watches, outputs, agentRouting, provider, model, repo, environment, runtimeMode, autoSettle, effort, persistentSession, useMcp, enabled. Each supplied board list replaces that list. Use configure_agent for existing protected agent settings. Only use known workspace provider IDs, never commands. Switching to or from T3 or a direct coding agent clears old project and execution settings. Use the exact catalog values for t3-connect (model is a JSON string containing [providerId,modelId], repo is project ID). Never invent credentials, repository, model, environment or provider IDs. Ask if missing. Only change permissions if explicitly requested. T3 and direct coding projects support runtimeMode approval-required, auto-accept-edits, auto or full-access.
{"op":"configure_agent","id":"writer","provider":"factory-codex","model":"default"}
For direct Codex (factory-codex) or Claude Code (factory-claude), use the user's signed-in local CLI subscription. Consult subscriptions for availability, catalog, profiles and profileCatalogs. Use the selected profile's own catalog. Use the selected model ID and optional supported effort, or leave effort empty for its default. Set environment to an existing local profile name or leave empty for the current account. Without repo the agent returns text only. For project work, use an explicitly supplied absolute local folder as repo. Changing the folder resets permissions to read-only, clears persistentSession and turns off MCP. Only enable persistentSession to reuse project sessions when requested. useMcp requires an explicit request and full-access in a project. Never grant permissions to run by editing a definition. The owner must authorize the saved agent.
{"op":"create_trigger","agent":"writer","id":"weekdays","kind":"schedule","cron":"0 9 * * 1-5","timezone":"America/Los_Angeles","task":"Prepare a draft."}
{"op":"create_trigger","board":"inbox","id":"incoming","kind":"webhook"}
{"op":"update_trigger","id":"weekdays","enabled":true,"cron":"0 8 * * 1-5"}
{"op":"remove_trigger","id":"weekdays"}
One target (agent or board). New triggers are paused. Schedule fields: cron, timezone, task. Webhook and Slack: optional secretEnv is a FACTORY_HOOK_ variable NAME only. Slack is for boards only and requires channel ID. update_trigger can also use newId. Enable only if asked. A disabled agent cannot run even with enabled triggers."##;

#[derive(Deserialize, Serialize, JsonSchema, Clone, Debug)]
#[serde(
    tag = "op",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum AgentEdit {
    /// Independent, disabled copy without wires. Triggers get fresh IDs and start paused.
    CloneAgent {
        id: String,
        new_id: String,
        name: String,
        x: Option<f64>,
        y: Option<f64>,
    },
    /// Set one or both appearance fields, or restore mint Gable.
    SetAgentAvatar {
        id: String,
        icon: Option<String>,
        color: Option<String>,
        #[serde(default)]
        reset: bool,
    },
    /// Patch existing agent settings. Each supplied board list replaces the entire list.
    ConfigureAgent {
        id: String,
        name: Option<String>,
        instructions: Option<String>,
        /// Append a paragraph without replacing the saved instructions.
        append_instructions: Option<String>,
        provider: Option<String>,
        model: Option<String>,
        repo: Option<String>,
        environment: Option<String>,
        effort: Option<String>,
        persistent_session: Option<bool>,
        use_mcp: Option<bool>,
        runtime_mode: Option<RuntimeMode>,
        auto_settle: Option<bool>,
        enabled: Option<bool>,
        watches: Option<Vec<String>>,
        outputs: Option<Vec<String>>,
        agent_routing: Option<bool>,
    },
    /// Add a paused schedule or webhook to one agent or board. Slack is board-only.
    CreateTrigger {
        id: String,
        agent: Option<String>,
        board: Option<String>,
        kind: String,
        cron: Option<String>,
        timezone: Option<String>,
        task: Option<String>,
        /// Environment variable name only. Never include the signing secret.
        secret_env: Option<String>,
        channel: Option<String>,
    },
    /// Change a schedule or signed trigger, or pause/resume it.
    UpdateTrigger {
        id: String,
        new_id: Option<String>,
        enabled: Option<bool>,
        cron: Option<String>,
        timezone: Option<String>,
        task: Option<String>,
        secret_env: Option<String>,
        channel: Option<String>,
    },
    /// Remove a trigger by workspace-wide ID. Existing work keeps its history.
    RemoveTrigger { id: String },
}

fn color_valid(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

fn appearance(entry: &Value) -> (&str, &str) {
    let icon = entry["icon"]
        .as_str()
        .filter(|v| FACES.contains(v))
        .unwrap_or("gable");
    let color = entry["color"]
        .as_str()
        .filter(|v| color_valid(v))
        .unwrap_or(MINT);
    (icon, color)
}

pub(crate) fn context(ws: &Workspace) -> Value {
    // Never forward arbitrary layout properties, task text, or host connection data.
    let mut identities = Vec::new();
    for f in &ws.factories {
        for a in &f.agents {
            if identities.len() >= 64 {
                return json!({"agents":identities,"truncated":true});
            }
            let (icon, color) = appearance(&f.layout["agentAvatars"][&a.id]);
            identities.push(json!({"id":a.id,"icon":icon,"color":color,"runtimeMode":a.runtime_mode,"autoSettle":a.auto_settle,
                "effort":a.effort,"persistentSession":a.persistent_session,"useMcp":a.use_mcp}));
        }
    }
    json!({"agents":identities,"truncated":false})
}

fn factory_for<'a>(ws: &'a mut Workspace, id: &str) -> Result<&'a mut Factory, String> {
    ws.factories
        .iter_mut()
        .find(|f| f.agents.iter().any(|a| a.id == id))
        .ok_or_else(|| format!("Unknown agent '{id}' in this workspace."))
}

fn layout_map<'a>(
    factory: &'a mut Factory,
    key: &str,
) -> Result<&'a mut Map<String, Value>, String> {
    if factory.layout.is_null() {
        factory.layout = json!({});
    }
    factory
        .layout
        .as_object_mut()
        .ok_or("Expected an object for the factory layout.")?
        .entry(key)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| format!("Expected an object for layout.{key}."))
}

fn copy_agent(
    ws: &mut Workspace,
    id: &str,
    new_id: String,
    name: String,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<String, String> {
    if ws.agent(&new_id).is_ok() {
        return Err("Choose an unused agent ID in this workspace.".into());
    }
    let mut copy = ws.agent(id)?.clone();
    copy.id = new_id.clone();
    copy.name = name.trim().to_owned();
    copy.enabled = false;
    copy.watches.clear();
    copy.outputs.clear();
    let mut used: HashSet<_> = ws.triggers().map(|(_, t)| t.id.clone()).collect();
    for trigger in &mut copy.triggers {
        let stem = format!("{new_id}-{}", trigger.id);
        for n in 1.. {
            let suffix = if n == 1 {
                String::new()
            } else {
                format!("-{n}")
            };
            let candidate = stem.chars().take(96 - suffix.len()).collect::<String>() + &suffix;
            if used.insert(candidate.clone()) {
                trigger.id = candidate;
                trigger.enabled = false;
                break;
            }
        }
    }
    let f = factory_for(ws, id)?;
    let positions = layout_map(f, "positions")?;
    let pos = format!("agent:{new_id}");
    if positions.contains_key(&pos) {
        return Err("This ID already has a canvas position.".into());
    }
    let (x, y) = match (x, y) {
        (Some(x), Some(y)) if x.is_finite() && y.is_finite() => (x, y),
        (None, None) => {
            let x = positions
                .get(&format!("agent:{id}"))
                .and_then(|v| v["x"].as_f64())
                .unwrap_or(0.);
            let y = positions
                .values()
                .filter_map(|v| v["y"].as_f64())
                .fold(0., f64::max)
                + 250.;
            (x, y)
        }
        _ => return Err("Supply both x and y as finite coordinates, or omit both.".into()),
    };
    positions.insert(pos, json!({"x":x,"y":y}));
    let avatars = layout_map(f, "agentAvatars")?;
    if avatars.contains_key(&new_id) {
        return Err("This ID already has an agent avatar.".into());
    }
    let mut avatar = avatars.get(id).cloned().unwrap_or_else(|| json!({}));
    let (icon, color) = appearance(&avatar);
    let (icon, color) = (json!(icon), json!(color));
    if !avatar.is_object() {
        avatar = json!({});
    }
    avatar["icon"] = icon;
    avatar["color"] = color;
    avatars.insert(new_id.clone(), avatar);
    f.agents.push(copy);
    Ok(format!(
        "Clone {id} as {name} ({new_id}) in {} · disabled, no connections, triggers paused",
        f.name
    ))
}

fn trigger_list<'a>(ws: &'a mut Workspace, id: &str) -> Result<&'a mut Vec<Trigger>, String> {
    ws.factories
        .iter_mut()
        .flat_map(|f| &mut f.agents)
        .map(|a| &mut a.triggers)
        .chain(ws.boards.iter_mut().map(|b| &mut b.triggers))
        .find(|items| items.iter().any(|t| t.id == id))
        .ok_or_else(|| format!("Unknown trigger '{id}' in this workspace."))
}

fn patch_trigger(
    t: &mut Trigger,
    cron: Option<String>,
    timezone: Option<String>,
    task: Option<String>,
    secret_env: Option<String>,
    channel: Option<String>,
) -> Result<(), String> {
    if t.kind != "schedule" && (cron.is_some() || timezone.is_some() || task.is_some()) {
        return Err("Only a schedule accepts cron, timezone or task.".into());
    }
    if (t.kind == "schedule" && secret_env.is_some()) || (t.kind != "slack" && channel.is_some()) {
        return Err("Use secretEnv only with a signed trigger and channel only with Slack.".into());
    }
    if let Some(v) = cron {
        t.cron = v;
    }
    if let Some(v) = timezone {
        t.timezone = v;
    }
    if let Some(v) = task {
        t.task = v;
    }
    if let Some(v) = secret_env {
        t.secret_env = v;
    }
    if let Some(v) = channel {
        t.channel = v;
    }
    Ok(())
}

// Keep failed edits out of the caller's working draft, including failed validation.
pub(crate) fn apply(ws: &mut Workspace, edit: AgentEdit) -> Result<String, String> {
    let mut next = ws.clone();
    let summary = mutate(&mut next, edit)?;
    next.validate()?;
    *ws = next;
    Ok(summary)
}

fn mutate(ws: &mut Workspace, edit: AgentEdit) -> Result<String, String> {
    match edit {
        AgentEdit::CloneAgent {
            id,
            new_id,
            name,
            x,
            y,
        } => copy_agent(ws, &id, new_id, name, x, y),
        AgentEdit::SetAgentAvatar {
            id,
            icon,
            color,
            reset,
        } => {
            if reset == (icon.is_some() || color.is_some()) {
                return Err("Choose an icon, a color or reset alone.".into());
            }
            if icon.as_deref().is_some_and(|v| !FACES.contains(&v))
                || color.as_deref().is_some_and(|v| !color_valid(v))
            {
                return Err("Choose a known icon and a six-digit #RRGGBB color.".into());
            }
            let avatars = layout_map(factory_for(ws, &id)?, "agentAvatars")?;
            let entry = avatars.entry(&id).or_insert_with(|| json!({}));
            if !entry.is_object() {
                return Err("Expected an object for agent appearance.".into());
            }
            if reset {
                entry["icon"] = json!("gable");
                entry["color"] = json!(MINT);
            }
            if let Some(icon) = icon {
                entry["icon"] = json!(icon);
            }
            if let Some(color) = color {
                entry["color"] = json!(color.to_ascii_lowercase());
            }
            let (face, tint) = appearance(entry);
            Ok(format!("Set {id} appearance to {face} {tint}"))
        }
        AgentEdit::ConfigureAgent {
            id,
            name,
            instructions,
            append_instructions,
            provider,
            model,
            repo,
            environment,
            effort,
            persistent_session,
            use_mcp,
            runtime_mode,
            auto_settle,
            enabled,
            watches,
            outputs,
            agent_routing,
        } => {
            let a = ws
                .factories
                .iter_mut()
                .flat_map(|f| &mut f.agents)
                .find(|a| a.id == id)
                .ok_or("Unknown agent in this workspace.")?;
            let before = json!(a);
            if let Some(p) = provider
                && p != a.provider
            {
                if p.is_empty()
                    || !p
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                {
                    return Err("Choose a provider ID, never a command or connection URL.".into());
                }
                a.model.clear();
                if [p.as_str(), a.provider.as_str()]
                    .iter()
                    .any(|p| matches!(*p, "t3-connect" | "factory-codex" | "factory-claude"))
                {
                    a.repo.clear();
                    a.environment.clear();
                    a.runtime_mode = RuntimeMode::default();
                    a.auto_settle = true;
                    a.effort.clear();
                    a.persistent_session = false;
                    a.use_mcp = false;
                }
                a.provider = p;
            }
            if let Some(v) = name {
                a.name = v.trim().into();
            }
            match (instructions, append_instructions) {
                (Some(_), Some(_)) => {
                    return Err("Choose either instructions or appendInstructions.".into());
                }
                (Some(v), None) => a.instructions = v,
                (None, Some(v)) => {
                    let rule = v.trim();
                    if rule.is_empty() {
                        return Err("Enter instructions to append.".into());
                    }
                    if !a
                        .instructions
                        .trim_end()
                        .split("\n\n")
                        .any(|paragraph| paragraph == rule)
                    {
                        if !a.instructions.is_empty() {
                            a.instructions.push_str("\n\n");
                        }
                        a.instructions.push_str(rule);
                    }
                }
                (None, None) => {}
            }
            if let Some(v) = model {
                if a.model != v {
                    a.effort.clear();
                }
                a.model = v;
            }
            if let Some(v) = repo {
                if a.repo != v && matches!(a.provider.as_str(), "factory-codex" | "factory-claude")
                {
                    a.runtime_mode = RuntimeMode::default();
                    a.persistent_session = false;
                    a.use_mcp = false;
                }
                a.repo = v;
            }
            if let Some(v) = environment {
                a.environment = v;
            }
            if let Some(v) = effort {
                a.effort = v;
            }
            if let Some(v) = persistent_session {
                a.persistent_session = v;
            }
            if let Some(v) = runtime_mode {
                a.runtime_mode = v;
                if v != RuntimeMode::FullAccess {
                    a.use_mcp = false;
                }
            }
            if let Some(v) = use_mcp {
                a.use_mcp = v;
            }
            if let Some(v) = auto_settle {
                a.auto_settle = v;
            }
            if let Some(v) = enabled {
                a.enabled = v;
            }
            if let Some(v) = watches {
                a.watches = v;
            }
            if let Some(v) = outputs {
                a.outputs = v;
            }
            if let Some(v) = agent_routing {
                a.agent_routing = v;
            }
            if a.provider == "factory-pi" && !crate::service::chat_provider::pi::valid(&a.model) {
                return Err("Choose a listed Pi model from the workspace connection.".into());
            }
            let after = json!(a);
            let fields = [
                "name",
                "instructions",
                "provider",
                "model",
                "repo",
                "environment",
                "effort",
                "persistentSession",
                "useMcp",
                "runtimeMode",
                "autoSettle",
                "enabled",
                "watches",
                "outputs",
                "agentRouting",
            ]
            .into_iter()
            .filter(|k| before[k] != after[k])
            .collect::<Vec<_>>();
            if fields.is_empty() {
                return Err("Choose a change to this agent.".into());
            }
            let mut summary = format!("Update {id} · {}", fields.join(", "));
            if fields.contains(&"watches") && !a.watches.is_empty() {
                summary.push_str(&format!(
                    " · {} · Previously delivered reports stay in history",
                    a.watches.join(", ")
                ));
            }
            if fields.contains(&"enabled") {
                summary.push_str(if a.enabled {
                    " · enable agent"
                } else {
                    " · disable agent"
                });
            }
            if fields.contains(&"provider") {
                summary.push_str(&format!(" · provider {}", a.provider));
            }
            if matches!(
                a.provider.as_str(),
                "factory-pi" | "factory-codex" | "factory-claude"
            ) && fields.contains(&"model")
                && !a.model.is_empty()
            {
                summary.push_str(&format!(" · model {}", a.model));
            }
            if fields.contains(&"useMcp") {
                summary.push_str(if a.use_mcp {
                    " · allow MCP tools"
                } else {
                    " · disable MCP tools"
                });
            }
            if fields.contains(&"runtimeMode") {
                summary.push_str(&format!(" · permissions {}", json!(a.runtime_mode)));
            }
            Ok(summary)
        }
        AgentEdit::CreateTrigger {
            id,
            agent,
            board,
            kind,
            cron,
            timezone,
            task,
            secret_env,
            channel,
        } => {
            let (target, items) = match (agent, board) {
                (Some(id), None) => {
                    if kind == "slack" {
                        return Err("Attach a Slack trigger to a board.".into());
                    }
                    (
                        format!("agent {id}"),
                        &mut ws
                            .factories
                            .iter_mut()
                            .flat_map(|f| &mut f.agents)
                            .find(|a| a.id == id)
                            .ok_or("Unknown agent.")?
                            .triggers,
                    )
                }
                (None, Some(id)) => (
                    format!("board {id}"),
                    &mut ws
                        .boards
                        .iter_mut()
                        .find(|b| b.id == id)
                        .ok_or("Unknown board.")?
                        .triggers,
                ),
                _ => return Err("Choose exactly one agent or board.".into()),
            };
            let mut t = Trigger {
                id: id.clone(),
                kind: kind.clone(),
                enabled: false,
                ..Default::default()
            };
            if kind != "schedule" {
                t.secret_env =
                    format!("FACTORY_HOOK_{}", id.to_ascii_uppercase().replace('-', "_"));
            }
            patch_trigger(&mut t, cron, timezone, task, secret_env, channel)?;
            items.push(t);
            Ok(format!("Add paused {kind} {id} to {target}"))
        }
        AgentEdit::UpdateTrigger {
            id,
            new_id,
            enabled,
            cron,
            timezone,
            task,
            secret_env,
            channel,
        } => {
            let t = trigger_list(ws, &id)?
                .iter_mut()
                .find(|t| t.id == id)
                .ok_or("Unknown trigger.")?;
            let before = json!(t);
            patch_trigger(t, cron, timezone, task, secret_env, channel)?;
            if let Some(v) = new_id {
                t.id = v;
            }
            if let Some(v) = enabled {
                t.enabled = v;
            }
            if json!(t) == before {
                return Err("Choose a change to this trigger.".into());
            }
            let state = if t.enabled { "enabled" } else { "paused" };
            let spec = if t.kind == "schedule" {
                format!(" · {} ({})", t.cron, t.timezone)
            } else {
                String::new()
            };
            let renamed = if t.id != id {
                format!(" → {}", t.id)
            } else {
                String::new()
            };
            let details = if before["secret_env"] != t.secret_env {
                " · signing key reference changed"
            } else if before["task"] != t.task {
                " · task changed"
            } else {
                ""
            };
            Ok(format!(
                "Update {} {id}{renamed} · {state}{spec}{details}",
                t.kind
            ))
        }
        AgentEdit::RemoveTrigger { id } => {
            let items = trigger_list(ws, &id)?;
            items.retain(|t| t.id != id);
            Ok(format!("Remove trigger {id} · keep run history"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{model::Config, service::chat_plan};
    fn sample() -> Workspace {
        Config::parse(include_bytes!("../../../factory.yaml"))
            .unwrap()
            .workspaces
            .remove(0)
    }
    fn run(ws: &mut Workspace, edit: Value) -> Result<String, String> {
        apply(
            ws,
            serde_json::from_value(edit).map_err(|err| err.to_string())?,
        )
    }

    #[test]
    fn clone_is_detached_paused_and_independent_with_workspace_unique_trigger_ids() {
        let mut ws = sample();
        let source = &mut ws.factories[0];
        source.layout["agentAvatars"] =
            json!({"writer":{"icon":"ridge","color":"#bb0111","future":"metadata"}});
        source.layout["future"] = json!([1, 2, 3]);
        source.agents[0].triggers[0].enabled = true;
        let mut duplicate = source.agents[0].triggers[0].clone();
        duplicate.id = "second-morning".into();
        ws.boards[0].triggers.push(duplicate);
        let prior = json!(ws.agent("writer").unwrap());
        let op = json!({"op":"clone_agent","id":"writer","newId":"second","name":"Second writer","x":70,"y":230});
        run(&mut ws, op.clone()).unwrap();
        let clone = ws.agent("second").unwrap();
        assert_eq!(clone.name, "Second writer");
        assert!(!clone.enabled && clone.watches.is_empty() && clone.outputs.is_empty());
        assert_eq!(clone.triggers[0].id, "second-morning-2");
        assert!(clone.triggers.iter().all(|t| !t.enabled));
        let layout = &ws.factories[0].layout;
        assert_eq!(layout["positions"]["agent:second"]["x"], 70.);
        assert_eq!(
            layout["agentAvatars"]["second"],
            layout["agentAvatars"]["writer"]
        );
        assert!(run(&mut ws, op).is_err());
        run(
            &mut ws,
            json!({"op":"set_agent_avatar","id":"second","icon":"pip","color":"#FE44FF"}),
        )
        .unwrap();
        let avatars = &ws.factories[0].layout["agentAvatars"];
        assert_eq!(
            avatars["second"],
            json!({"icon":"pip","color":"#fe44ff","future":"metadata"})
        );
        assert_eq!(avatars["writer"]["icon"], "ridge");
        run(
            &mut ws,
            json!({"op":"set_agent_avatar","id":"second","reset":true}),
        )
        .unwrap();
        assert_eq!(
            ws.factories[0].layout["agentAvatars"]["second"]["color"],
            MINT
        );
        assert_eq!(ws.factories[0].layout["future"], json!([1, 2, 3]));
        assert_eq!(json!(ws.agent("writer").unwrap()), prior);
    }

    #[test]
    fn change_four_protected_icons_in_one_review_without_touching_execution() {
        let mut ws = sample();
        let f = &mut ws.factories[0];
        f.agents[0].provider = "configured-worker".into();
        for id in ["scout", "audit", "seo"] {
            let mut agent = f.agents[0].clone();
            agent.id = id.into();
            agent.triggers.clear();
            f.agents.push(agent);
        }
        f.layout["agentAvatars"] = json!({"writer":{"icon":"gable","color":"#abcdef"}});
        let before = json!(f.agents);
        let changes = f
            .agents
            .iter()
            .zip(["shift", "ridge", "pip", "bud"])
            .map(|(a, icon)| json!({"op":"set_agent_avatar","id":a.id,"icon":icon}))
            .collect::<Vec<_>>();
        let raw = json!({"answer":"Review four icons.","changes":changes}).to_string();
        let (_, summary, next) = chat_plan::reviewed(&ws, &raw).unwrap();
        assert_eq!(summary.len(), 4);
        let saved = &next.factories[0];
        assert_eq!(json!(saved.agents), before);
        let icons = &saved.layout["agentAvatars"];
        assert_eq!(icons["writer"]["color"], "#abcdef");
        for edit in changes {
            assert_eq!(icons[edit["id"].as_str().unwrap()]["icon"], edit["icon"]);
        }
    }

    #[test]
    fn reviewed_configuration_also_works_for_live_agents() {
        let mut ws = sample();
        ws.factories[0].agents[0].provider = "configured-worker".into();
        let raw=json!({"answer":"Review provider change.","changes":[
            {"op":"configure_agent","id":"writer","provider":"t3-connect","model":"[\"codex\",\"default\"]","repo":"project","environment":"mac","runtimeMode":"auto-accept-edits","autoSettle":false,"enabled":false,"agentRouting":true,"name":"Writer","instructions":"Summarize {{input}}","watches":[],"outputs":["specs"]},
            {"op":"clone_agent","id":"writer","newId":"writer-2","name":"Writer 2"},
            {"op":"set_agent_avatar","id":"writer-2","icon":"bud"},
            {"op":"update_trigger","id":"morning","enabled":true}
        ]}).to_string();
        assert!(chat_plan::propose(&ws, &raw).is_err());
        let (_, summary, mut next) = chat_plan::reviewed(&ws, &raw).unwrap();
        assert_eq!(summary.len(), 4);
        assert!(summary[0].contains("auto-accept-edits"));
        let a = next.agent("writer").unwrap();
        assert!(a.agent_routing && !a.enabled && !a.auto_settle && a.triggers[0].enabled);
        assert_eq!(a.runtime_mode, RuntimeMode::AutoAcceptEdits);
        assert_eq!(a.instructions, "Summarize {{input}}");
        assert_eq!(a.environment, "mac");
        assert_eq!(a.repo, "project");
        assert_eq!(a.model, "[\"codex\",\"default\"]");
        assert_eq!(next.agent("writer-2").unwrap().provider, "t3-connect");
        assert_eq!(ws.agent("writer").unwrap().provider, "configured-worker");
        assert_eq!(context(&next)["agents"][1]["icon"], "bud");
        run(
            &mut next,
            json!({"op":"configure_agent","id":"writer","provider":"mock"}),
        )
        .unwrap();
        let a = next.agent("writer").unwrap();
        assert!(a.model.is_empty() && a.repo.is_empty() && a.environment.is_empty());
        assert_eq!(a.runtime_mode, RuntimeMode::ApprovalRequired);
    }

    #[test]
    fn subscription_settings_are_reviewed_and_reset_when_switching_providers() {
        let ws = sample();
        let raw = json!({"answer":"Review agent settings.","changes":[
            {"op":"configure_agent","id":"writer","provider":"factory-claude","repo":"/workspace/demo",
             "model":"sonnet","environment":"Sales Mac","runtimeMode":"full-access","effort":"high",
             "persistentSession":true,"useMcp":true}
        ]}).to_string();
        assert!(chat_plan::propose(&ws, &raw).is_err());
        let (_, summary, mut next) = chat_plan::reviewed(&ws, &raw).unwrap();
        assert!(summary[0].contains("allow MCP tools"));
        assert!(summary[0].contains("full-access"));
        let current = context(&next);
        assert_eq!(current["agents"][0]["useMcp"], true);
        assert_eq!(current["agents"][0]["persistentSession"], true);
        assert_eq!(current["agents"][0]["effort"], "high");
        let mut restricted = next.clone();
        run(
            &mut restricted,
            json!({"op":"configure_agent","id":"writer","runtimeMode":"approval-required"}),
        )
        .unwrap();
        assert!(!restricted.agent("writer").unwrap().use_mcp);
        run(
            &mut restricted,
            json!({"op":"configure_agent","id":"writer","repo":""}),
        )
        .unwrap();
        assert!(!restricted.agent("writer").unwrap().persistent_session);
        run(&mut next, json!({"op":"configure_agent","id":"writer","provider":"factory-codex","model":"default"})).unwrap();
        let a = next.agent("writer").unwrap();
        assert_eq!(a.model, "default");
        assert!(a.repo.is_empty() && a.environment.is_empty() && a.effort.is_empty());
        assert!(a.runtime_mode.supervised() && !a.use_mcp && !a.persistent_session);
    }

    #[test]
    fn trigger_changes_retain_identity_and_secret_references() {
        let mut ws = sample();
        run(
            &mut ws,
            json!({"op":"create_trigger","kind":"webhook","agent":"developer","id":"new-hook"}),
        )
        .unwrap();
        let hook = &ws.agent("developer").unwrap().triggers[0];
        assert!(!hook.enabled);
        assert_eq!(hook.secret_env, "FACTORY_HOOK_NEW_HOOK");
        run(
            &mut ws,
            json!({"op":"update_trigger","id":"new-hook","newId":"renamed-hook","enabled":true}),
        )
        .unwrap();
        let hook = &ws.agent("developer").unwrap().triggers[0];
        assert!(hook.enabled);
        assert_eq!(hook.id, "renamed-hook");
        assert_eq!(hook.secret_env, "FACTORY_HOOK_NEW_HOOK");
        run(&mut ws,json!({"op":"update_trigger","id":"morning","cron":"0 10 * * 1-5","timezone":"America/New_York","task":"Prepare digest."})).unwrap();
        let schedule = &ws.agent("writer").unwrap().triggers[0];
        assert_eq!(schedule.cron, "0 10 * * 1-5");
        assert_eq!(schedule.timezone, "America/New_York");
        assert_eq!(schedule.task, "Prepare digest.");
        assert!(!schedule.enabled);
        run(&mut ws,json!({"op":"create_trigger","kind":"slack","board":"inbox","id":"from-slack","channel":"C123"})).unwrap();
        run(
            &mut ws,
            json!({"op":"update_trigger","id":"from-slack","enabled":true,"channel":"G333"}),
        )
        .unwrap();
        assert_eq!(ws.boards[0].triggers[0].channel, "G333");
        assert!(ws.boards[0].triggers[0].enabled);
        assert!(!context(&ws).to_string().contains("FACTORY_HOOK_"));
        run(&mut ws, json!({"op":"remove_trigger","id":"from-slack"})).unwrap();
        assert!(ws.boards[0].triggers.is_empty());
        assert!(ws.agent("developer").unwrap().triggers[0].enabled);
    }

    #[test]
    fn invalid_edits_leave_the_workspace_unchanged() {
        let mut ws = sample();
        let before = json!(ws);
        for op in [
            json!({"op":"clone_agent","id":"writer","newId":"developer","name":"Existing ID"}),
            json!({"op":"clone_agent","id":"writer","newId":"x","name":"Incomplete","x":1}),
            json!({"op":"clone_agent","id":"writer","newId":"X","name":"Bad ID"}),
            json!({"op":"set_agent_avatar","id":"writer","icon":"unknown"}),
            json!({"op":"set_agent_avatar","id":"writer","reset":true,"color":"#000000"}),
            json!({"op":"configure_agent","id":"writer","runtimeMode":"full-access"}),
            json!({"op":"configure_agent","id":"writer","provider":"factory-codex","runtimeMode":"full-access"}),
            json!({"op":"configure_agent","id":"writer","provider":"factory-claude","persistentSession":true}),
            json!({"op":"configure_agent","id":"writer","provider":"factory-codex","repo":"/project","useMcp":true}),
            json!({"op":"configure_agent","id":"writer","provider":"factory-claude","repo":"../repo"}),
            json!({"op":"configure_agent","id":"writer","provider":"factory-codex","environment":"../profile"}),
            json!({"op":"configure_agent","id":"writer","provider":"factory-codex","effort":"--help"}),
            json!({"op":"configure_agent","id":"writer","provider":"t3-connect","persistentSession":true}),
            json!({"op":"configure_agent","id":"writer","provider":"run a command"}),
            json!({"op":"configure_agent","id":"writer","command":"bad"}),
            json!({"op":"configure_agent","id":"writer","provider":"factory-pi","model":"https://elsewhere.example/chat"}),
            json!({"op":"configure_agent","id":"writer","provider":"factory-pi","model":"ollama/remote-cloud"}),
            json!({"op":"configure_agent","id":"writer","outputs":["missing"]}),
            json!({"op":"configure_agent","id":"writer","watches":["resolved"]}),
            json!({"op":"create_trigger","id":"slack","kind":"slack","agent":"writer","channel":"C111"}),
            json!({"op":"update_trigger","id":"morning","newId":"ticket"}),
            json!({"op":"update_trigger","id":"ticket","secretEnv":"actual password"}),
            json!({"op":"update_trigger","id":"ticket","cron":"* * * * *"}),
            json!({"op":"update_trigger","id":"morning","cron":"bad"}),
            json!({"op":"remove_trigger","id":"missing"}),
        ] {
            assert!(run(&mut ws, op.clone()).is_err(), "{op}");
            assert_eq!(json!(ws), before);
        }
    }
}
