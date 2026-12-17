//! Portable factory format. All references are workspace-local, including triggers.
pub mod image;
pub mod logo;
use crate::triggers;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::Path,
};

pub const MAX_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, Default, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub version: u32,
    pub workspaces: Vec<Workspace>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    /// A built-in symbol (gate, orbit, layers, spark, film, wave) or a static
    /// data:image/png;base64,... logo up to 96 KiB and 256 × 256 pixels.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub logo: String,
    #[serde(default)]
    pub boards: Vec<Board>,
    #[serde(default)]
    pub factories: Vec<Factory>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Board {
    pub id: String,
    pub name: String,
    /// Hold new arrivals for human review before a watcher or publisher can take them.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub review: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub triggers: Vec<Trigger>,
}

/// An agent trigger assigns work immediately. A board trigger follows the
/// board's review policy before the first eligible subscriber can claim it.
#[derive(Clone, Copy)]
pub enum Destination<'a> {
    Board(&'a Board),
    Agent(&'a Agent),
}

impl Destination<'_> {
    pub fn enabled(self) -> bool {
        match self {
            Self::Board(_) => true,
            Self::Agent(a) => a.enabled,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Factory {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub agents: Vec<Agent>,
    #[serde(default)]
    pub layout: serde_json::Value,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RuntimeMode {
    #[default]
    ApprovalRequired,
    AutoAcceptEdits,
    Auto,
    FullAccess,
}

impl RuntimeMode {
    pub fn supervised(&self) -> bool {
        *self == Self::ApprovalRequired
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(extend(
    "if" = {"properties":{"provider":{"const":"unconfigured"}},"required":["provider"]},
    "then" = {"properties":{"enabled":{"const":false}},"required":["enabled"]}
))]
pub struct Agent {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub instructions: String,
    /// Choose a worker, or use unconfigured with enabled: false while designing.
    #[schemars(extend("not" = {"const":"manual"}))]
    #[serde(default = "mock")]
    pub provider: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub repo: String,
    #[serde(default)]
    pub environment: String,
    /// Reasoning level advertised by the selected direct Codex or Claude Code model.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub effort: String,
    /// Reuse a direct coding agent session for this approved project.
    #[serde(
        rename = "persistentSession",
        default,
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub persistent_session: bool,
    /// Allow a full-access direct coding agent to use its configured MCP tools.
    #[serde(rename = "useMcp", default, skip_serializing_if = "std::ops::Not::not")]
    pub use_mcp: bool,
    /// Requested execution permission for T3 or a direct coding agent in a project.
    #[serde(
        rename = "runtimeMode",
        default,
        skip_serializing_if = "RuntimeMode::supervised"
    )]
    pub runtime_mode: RuntimeMode,
    /// Settle completed T3 agent threads. Omitted by default for old snapshots.
    #[serde(
        rename = "autoSettle",
        default = "yes",
        skip_serializing_if = "is_true"
    )]
    pub auto_settle: bool,
    #[serde(default)]
    pub watches: Vec<String>,
    #[serde(default)]
    pub outputs: Vec<String>,
    /// Let the agent choose individual tasks for its connected output boards.
    #[serde(
        rename = "agentRouting",
        default,
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub agent_routing: bool,
    // Read legacy YAML and already-bound task snapshots. Portable agents
    // no longer expose approval, and saves reject an unmigrated true value.
    #[schemars(skip)]
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub approval: bool,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub triggers: Vec<Trigger>,
}

fn mock() -> String {
    "mock".to_owned()
}
fn is_true(value: &bool) -> bool {
    *value
}

fn yes() -> bool {
    true
}

impl Default for Agent {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            instructions: String::new(),
            provider: mock(),
            model: String::new(),
            repo: String::new(),
            environment: String::new(),
            effort: String::new(),
            persistent_session: false,
            use_mcp: false,
            runtime_mode: RuntimeMode::default(),
            auto_settle: true,
            watches: vec![],
            outputs: vec![],
            agent_routing: false,
            approval: false,
            enabled: true,
            triggers: vec![],
        }
    }
}

impl Agent {
    fn validate_execution(&self) -> Result<(), String> {
        let direct = matches!(self.provider.as_str(), "factory-codex" | "factory-claude");
        if !direct {
            if !self.runtime_mode.supervised() && self.provider != "t3-connect" {
                return Err("Only T3 Code or direct Codex and Claude Code projects can select an elevated runtimeMode.".into());
            }
            if !self.effort.is_empty() || self.persistent_session || self.use_mcp {
                return Err(
                    "effort, persistentSession and useMcp require direct Codex or Claude Code."
                        .into(),
                );
            }
            return Ok(());
        }
        if !matches!(
            self.effort.as_str(),
            "" | "low" | "medium" | "high" | "xhigh" | "max"
        ) {
            return Err("Choose a supported reasoning effort or leave it blank.".into());
        }
        if self.environment.trim() != self.environment
            || self.environment.contains(['/', '\\'])
            || self.environment.chars().any(char::is_control)
        {
            return Err(
                "Use a local profile name or leave environment blank for the default account."
                    .into(),
            );
        }
        if self.repo.is_empty() {
            if !self.runtime_mode.supervised() || self.persistent_session || self.use_mcp {
                return Err(
                    "Choose a project folder for elevated permissions, persistent sessions or MCP."
                        .into(),
                );
            }
        } else if !Path::new(&self.repo).is_absolute() || self.repo.chars().any(char::is_control) {
            return Err("Use an absolute local project folder path for repo.".into());
        }
        if self.use_mcp && self.runtime_mode != RuntimeMode::FullAccess {
            return Err("MCP tools require full-access on a direct coding agent.".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Trigger {
    pub id: String,
    pub kind: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub cron: String,
    #[serde(default = "utc")]
    pub timezone: String,
    #[serde(default)]
    pub task: String,
    #[serde(default)]
    pub secret_env: String,
    #[serde(default)]
    pub channel: String,
}

impl Trigger {
    pub(crate) fn scheduled_input(&self) -> &str {
        if self.task.is_empty() {
            "Scheduled run"
        } else {
            &self.task
        }
    }
}

fn utc() -> String {
    "UTC".into()
}
impl Default for Trigger {
    fn default() -> Self {
        Self {
            id: String::new(),
            kind: String::new(),
            enabled: true,
            cron: String::new(),
            timezone: utc(),
            task: String::new(),
            secret_env: String::new(),
            channel: String::new(),
        }
    }
}

fn register<'a>(
    set: &mut HashSet<&'a str>,
    kind: &str,
    id: &'a str,
    name: &str,
) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 96
        || !id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
    {
        return Err(format!(
            "Invalid {kind} ID '{id}'. Use 1–96 lowercase letters, digits, underscores or hyphens."
        ));
    }
    if !set.insert(id) {
        return Err(format!("Duplicate {kind} ID '{id}'."));
    }
    if name.trim().is_empty() {
        return Err(format!("{kind} '{id}' needs a name."));
    }
    Ok(())
}

impl Config {
    pub fn load(path: &Path) -> Result<Self, String> {
        let data = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
        Self::parse(&data)
    }
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() > MAX_BYTES {
            return Err("Factory definition exceeds 4 MiB.".into());
        }
        let mut config: Self = serde_yaml_ng::from_slice(bytes).map_err(|e| e.to_string())?;
        for ws in &mut config.workspaces {
            ws.migrate_approvals();
            // Only migrate definitions read from disk. A task already bound to
            // the old worker keeps its snapshot and can still be answered.
            for agent in ws.factories.iter_mut().flat_map(|f| &mut f.agents) {
                if agent.provider == "manual" {
                    agent.provider = "unconfigured".into();
                    agent.enabled = false;
                }
            }
        }
        config.validate()?;
        Ok(config)
    }
    pub fn workspace(&self, id: &str) -> Result<&Workspace, String> {
        self.workspaces
            .iter()
            .find(|w| w.id == id)
            .ok_or_else(|| format!("Unknown workspace '{id}'."))
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.version != 1 {
            return Err(format!(
                "Unsupported factory version {}. Expected 1.",
                self.version
            ));
        }
        if self.workspaces.is_empty() {
            return Err("Define at least one workspace.".into());
        }
        let mut ids = HashSet::new();
        for ws in &self.workspaces {
            register(&mut ids, "workspace", &ws.id, &ws.name)?;
            ws.validate()
                .map_err(|e| format!("Workspace '{}': {e}", ws.id))?;
        }
        Ok(())
    }
}
impl Workspace {
    // Migration is in memory only. A later explicit save writes board reviews.
    // Reserve unresolved references too, so a generated terminal board cannot
    // accidentally connect a watcher or mask an invalid legacy definition.
    fn migrate_approvals(&mut self) {
        if !self.agents().any(|agent| agent.approval) {
            return;
        }
        let mut used: HashSet<_> = self
            .boards
            .iter()
            .map(|b| b.id.clone())
            .chain(
                self.agents()
                    .flat_map(|a| a.watches.iter().chain(&a.outputs))
                    .cloned(),
            )
            .collect();
        let mut reviewed = HashSet::new();
        for agent in self.factories.iter_mut().flat_map(|f| &mut f.agents) {
            if !std::mem::take(&mut agent.approval) {
                continue;
            }
            if agent.outputs.is_empty() {
                let mut n = 1;
                let id = loop {
                    let suffix = if n == 1 {
                        "-results".to_string()
                    } else {
                        format!("-results-{n}")
                    };
                    let stem: String = agent.id.chars().take(96 - suffix.len()).collect();
                    let id = stem + &suffix;
                    if used.insert(id.clone()) {
                        break id;
                    }
                    n += 1;
                };
                self.boards.push(Board {
                    id: id.clone(),
                    name: format!("{} results", agent.name),
                    ..Default::default()
                });
                agent.outputs.push(id);
            }
            reviewed.extend(agent.outputs.iter().cloned());
        }
        for board in &mut self.boards {
            board.review |= reviewed.contains(&board.id);
        }
    }

    pub fn board(&self, id: &str) -> Result<&Board, String> {
        self.boards
            .iter()
            .find(|b| b.id == id)
            .ok_or_else(|| format!("Unknown board '{id}' in workspace '{}'.", self.id))
    }

    pub fn agents(&self) -> impl Iterator<Item = &Agent> {
        self.factories.iter().flat_map(|f| &f.agents)
    }
    // A terminal board is an intentional place to collect results. A board
    // with disabled consumers will resume delivery when one is enabled again.
    pub fn idle_boards(&self) -> HashMap<&str, &'static str> {
        let mut labels: HashMap<_, _> = self
            .boards
            .iter()
            .map(|b| (b.id.as_str(), "terminal board · no watchers"))
            .collect();
        for a in self.agents() {
            for id in &a.watches {
                if a.enabled {
                    labels.remove(id.as_str());
                } else if let Some(label) = labels.get_mut(id.as_str()) {
                    *label = "all watchers disabled";
                }
            }
        }
        labels
    }

    pub fn agent(&self, id: &str) -> Result<&Agent, String> {
        self.agents()
            .find(|a| a.id == id)
            .ok_or_else(|| format!("Unknown agent '{id}' in workspace '{}'.", self.id))
    }
    pub fn triggers(&self) -> impl Iterator<Item = (Destination<'_>, &Trigger)> {
        let directed = self
            .agents()
            .flat_map(|a| a.triggers.iter().map(move |t| (Destination::Agent(a), t)));
        let shared = self
            .boards
            .iter()
            .flat_map(|b| b.triggers.iter().map(move |t| (Destination::Board(b), t)));
        directed.chain(shared)
    }
    pub fn validate(&self) -> Result<(), String> {
        logo::validate(&self.logo)?;
        let mut boards = HashSet::new();
        let mut factories = HashSet::new();
        let mut agents = HashSet::new();
        let mut triggers = HashSet::new();
        let mut successors: HashMap<&str, Vec<&str>> = HashMap::new();
        let mut incoming = HashMap::new();
        for b in &self.boards {
            register(&mut boards, "board", &b.id, &b.name)?;
            incoming.insert(b.id.as_str(), 0usize);
        }
        for f in &self.factories {
            image::validate(&f.layout)?;
            f.validate_metric_links()?;
            register(&mut factories, "factory", &f.id, &f.name)?;
            for a in &f.agents {
                register(&mut agents, "agent", &a.id, &a.name)?;
                if a.approval {
                    return Err(format!(
                        "Agent '{}' uses legacy approval. Set review: true on its output boards instead.",
                        a.id
                    ));
                }
                a.validate_execution()
                    .map_err(|e| format!("Agent '{}': {e}", a.id))?;
                if a.provider == "manual" {
                    return Err(format!(
                        "Agent '{}' uses the retired manual provider. Choose a provider or use unconfigured with enabled: false. Set review: true on channels for human approval.",
                        a.id
                    ));
                }
                if a.provider == "unconfigured" && a.enabled {
                    return Err(format!(
                        "Choose a provider before enabling agent '{}'.",
                        a.id
                    ));
                }
                if a.provider.trim().is_empty() {
                    return Err(format!("Choose a provider for agent '{}'.", a.id));
                }
                if a.instructions.len() > crate::engine::LIMIT {
                    return Err(format!("Instructions exceed 64 KiB for agent {}", a.id));
                }
                for links in [&a.watches, &a.outputs] {
                    let mut seen = HashSet::new();
                    for b in links {
                        if !boards.contains(b.as_str()) {
                            return Err(format!(
                                "Agent '{}' references missing board '{b}'.",
                                a.id
                            ));
                        }
                        if !seen.insert(b) {
                            return Err(format!("Duplicate connection on '{}' to '{b}'.", a.id));
                        }
                    }
                }
                // Use a bipartite graph so the memory cost stays linear in the wire count.
                for b in &a.watches {
                    successors.entry(b).or_default().push(&a.id);
                }
            }
        }
        for (_, t) in self.triggers() {
            register(&mut triggers, "trigger", &t.id, &t.kind)?;
            triggers::validate(t).map_err(|e| format!("Trigger '{}': {e}", t.id))?;
        }
        // Mark an agent ready once all its input boards have been visited.
        let mut remaining = HashMap::new();
        for a in self.agents() {
            remaining.insert(a.id.as_str(), (a, a.watches.len()));
            if !a.watches.is_empty() {
                for b in &a.outputs {
                    *incoming.get_mut(b.as_str()).unwrap() += 1;
                }
            }
        }
        let mut queue: VecDeque<_> = incoming
            .iter()
            .filter(|(_, n)| **n == 0)
            .map(|(&b, _)| b)
            .collect();
        while let Some(b) = queue.pop_front() {
            for id in successors.get(b).into_iter().flatten() {
                let (a, n) = remaining.get_mut(id).unwrap();
                *n -= 1;
                if *n == 0 {
                    for out in &a.outputs {
                        let count = incoming.get_mut(out.as_str()).unwrap();
                        *count -= 1;
                        if *count == 0 {
                            queue.push_back(out);
                        }
                    }
                }
            }
        }
        if incoming.values().any(|n| *n > 0) {
            return Err("Circular board connection. Use a separate output board.".into());
        }
        Ok(())
    }
}

/// The mock provider and the offline simulator share this bounded expansion.
pub fn render(agent: &Agent, input: &str) -> Result<String, String> {
    use crate::engine::{LIMIT, check_text};
    check_text(input)?;
    let template = agent.instructions.trim();
    if template.is_empty() {
        return Ok(input.into());
    }
    let token = "{{input}}";
    let count = template.matches(token).count();
    let len = if count == 0 {
        template.len() + 2 + input.len()
    } else {
        template.len() - count * token.len() + count * input.len()
    };
    if len > LIMIT {
        return Err("Simulated output exceeds 64 KiB.".into());
    }
    Ok(if count == 0 {
        format!("{template}\n\n{input}")
    } else {
        template.replace(token, input)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Config {
        Config::parse(include_bytes!("../examples/support/factory.yaml")).unwrap()
    }
    #[test]
    fn direct_agent_snapshots_default_to_restricted_text_and_roundtrip_project_options() {
        for provider in ["factory-codex", "factory-claude"] {
            let mut agent: Agent = serde_json::from_value(serde_json::json!({
                "id":"writer", "name":"Writer", "provider":provider, "model":"default"
            }))
            .unwrap();
            agent.validate_execution().unwrap();
            let old = serde_json::to_value(&agent).unwrap();
            for field in ["runtimeMode", "effort", "persistentSession", "useMcp"] {
                assert!(old.get(field).is_none());
            }
            agent.repo = "/projects/Weekly Reports".into();
            agent.environment = "Sales Mac".into();
            agent.model = "example".into();
            agent.effort = "high".into();
            agent.persistent_session = true;
            for mode in [
                RuntimeMode::ApprovalRequired,
                RuntimeMode::AutoAcceptEdits,
                RuntimeMode::Auto,
                RuntimeMode::FullAccess,
            ] {
                agent.runtime_mode = mode;
                agent.validate_execution().unwrap();
                agent.use_mcp = true;
                assert_eq!(
                    agent.validate_execution().is_ok(),
                    mode == RuntimeMode::FullAccess
                );
                agent.use_mcp = false;
            }
            agent.use_mcp = true;
            let wire = serde_json::to_value(&agent).unwrap();
            assert_eq!(wire["useMcp"], true);
            assert_eq!(wire["persistentSession"], true);
            assert_eq!(wire["effort"], "high");
            let restored: Agent = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(serde_json::to_value(restored).unwrap(), wire);
        }
    }
    #[test]
    fn isolation_and_shared_boards() {
        let mut cfg = sample();
        assert!(cfg.workspace("sandbox").unwrap().agent("writer").is_err());
        let mut writer = cfg.workspaces[0].agent("writer").unwrap().clone();
        writer.id = "other".into();
        cfg.workspaces[1].factories[0].agents.push(writer);
        assert!(
            cfg.validate()
                .unwrap_err()
                .contains("missing board 'specs'")
        );
    }
    #[test]
    fn reject_loops_even_across_factories() {
        let mut cfg = sample();
        cfg.workspaces[0].factories[1].agents[0]
            .outputs
            .push("inbox".into());
        assert!(cfg.validate().unwrap_err().contains("Circular"));
    }
    #[test]
    fn reject_duplicate_triggers_and_wires() {
        let mut cfg = sample();
        let t = cfg.workspaces[0].factories[0].agents[0].triggers[0].clone();
        cfg.workspaces[0].factories[1].agents[0].triggers.push(t);
        assert!(cfg.validate().unwrap_err().contains("Duplicate trigger"));
        cfg.workspaces[0].factories[1].agents[0].triggers.clear();
        cfg.workspaces[0].factories[0].agents[0]
            .watches
            .push("inbox".into());
        assert!(cfg.validate().unwrap_err().contains("Duplicate connection"));
    }
    #[test]
    fn strict_version_and_unknown_fields() {
        for text in [
            "version: 2\nworkspaces: []",
            "version: 1\nworkspaces: [{id: test, name: Test, boads: []}]",
            "version: 1\nworkspaces: [{id: '../x', name: Test}]",
        ] {
            assert!(Config::parse(text.as_bytes()).is_err());
        }
    }
    #[test]
    fn bound_output_before_replacement() {
        let mut agent = Agent::default();
        assert_eq!(render(&agent, "example").unwrap(), "example");
        agent.instructions = "{{input}}".repeat(3000);
        assert!(render(&agent, &"x".repeat(65536)).is_err());
    }
}
