//! Workspace-local templates. Only a published snapshot is copied.
use crate::model::{Agent, Binding, Board, Factory, FactoryTemplate, Trigger, Workspace};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

pub(crate) const GUIDE: &str = r#"Reuse factories with these reviewed edits. design.templates lists sources and linked factories. No history, grants or enabled schedules are copied.
{"op":"save_factory_template","factory":"support","id":"help","name":"Support flow"}
{"op":"create_from_template","template":"help","id":"west","name":"West"}
{"op":"create_from_template","template":"maintenance","id":"web","name":"Web","repository":"org/web","sentry":"org/web,org/frontend","time":"21:00","timezone":"America/Montevideo"}
For maintenance supply repository owner/repo and comma-separated Sentry org/project slugs. Time is HH:MM local. Optionally set environment, project and model together using exact T3 catalog IDs and model as a JSON string [providerId,modelId]. Otherwise leave unconfigured. All agents start disabled. The first maintenance factory is its editable source. For custom templates use {{factory}}, {{repository}}, {{sentry}} in instructions. Review project-specific text.
{"op":"update_factory_template","template":"help"}
Publish edits from the saved source to all linked factories only on explicit request. Preserve local overrides and permissions."#;

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Edit {
    #[serde(rename = "save_factory_template")]
    Save {
        factory: String,
        id: String,
        name: String,
    },
    #[serde(rename = "create_from_template")]
    Create {
        template: String,
        id: String,
        name: String,
        repository: Option<String>,
        sentry: Option<String>,
        time: Option<String>,
        timezone: Option<String>,
        project: Option<String>,
        environment: Option<String>,
        model: Option<String>,
    },
    #[serde(rename = "update_factory_template")]
    Update { template: String },
}

pub(crate) fn context(ws: &Workspace) -> Value {
    let mut items = vec![];
    if !ws.templates.iter().any(|t| t.id == "maintenance") {
        items.push(json!({"id":"maintenance","name":"Project maintenance"}));
    }
    for t in &ws.templates {
        items.push(json!({"id":t.id,"name":t.name.chars().take(96).collect::<String>(),"source":t.source.id,
            "linked":ws.factories.iter().filter(|f|f.binding.as_ref().is_some_and(|b|b.template==t.id)).map(|f|&f.id).collect::<Vec<_>>()}));
    }
    json!(items)
}
fn schedules(items: &mut Vec<Trigger>) {
    items.retain(|t| t.kind == "schedule");
    for t in items {
        t.enabled = false;
    }
}
fn capture(
    ws: &Workspace,
    factory: &str,
    id: String,
    name: String,
) -> Result<FactoryTemplate, String> {
    let mut source = ws
        .factories
        .iter()
        .find(|f| f.id == factory)
        .ok_or("Template source not found.")?
        .clone();
    let mut boards = vec![];
    for board in &ws.boards {
        if source
            .agents
            .iter()
            .any(|a| a.watches.contains(&board.id) || a.outputs.contains(&board.id))
            || !source.layout["positions"][format!("board:{}", board.id)].is_null()
        {
            let mut copy = board.clone();
            schedules(&mut copy.triggers);
            boards.push(copy);
        }
    }
    if let Some(map) = source.layout.as_object_mut() {
        map.remove("comments");
    }
    for a in &mut source.agents {
        schedules(&mut a.triggers);
        a.enabled = false;
        a.runtime_mode = Default::default();
        if a.provider != "mock" {
            a.provider = "unconfigured".into();
            a.model.clear();
            a.environment.clear();
            a.repo.clear();
            a.reasoning_effort = None;
        }
    }
    // Store project settings on the instance only. A renamed source may still
    // have the original display name in its generated header.
    if let Some(b) = &mut source.binding {
        if b.maintenance {
            let suffix = format!(" · Repositorio: {} · Sentry: {}", b.repository, b.sentry);
            for a in &mut source.agents {
                if let Some((line, body)) = a.instructions.split_once('\n')
                    && line.starts_with("Proyecto: ")
                    && line.ends_with(&suffix)
                {
                    a.instructions = format!(
                        "Proyecto: {{{{factory}}}} · Repositorio: {{{{repository}}}} · Sentry: {{{{sentry}}}}\n{body}"
                    );
                }
            }
            for board in &mut boards {
                if let Some((label, _)) = board.name.split_once(" · ") {
                    board.name = format!("{label} · {{{{factory}}}}");
                }
            }
        }
        *b = Binding {
            maintenance: b.maintenance,
            template: b.template.clone(),
            ..Default::default()
        };
    }
    Ok(FactoryTemplate {
        id,
        name,
        source,
        boards,
    })
}
fn maintenance() -> FactoryTemplate {
    serde_yaml_ng::from_str(include_str!("maintenance.yaml")).expect("bundled maintenance template")
}
fn slug_pair(s: &str) -> bool {
    let valid = |s: &str| {
        !s.is_empty()
            && s.len() <= 100
            && s != "."
            && s != ".."
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    };
    s.split_once('/').is_some_and(|(a, b)| valid(a) && valid(b))
}
fn cron(time: &str) -> Result<String, String> {
    let invalid = "Enter a local time in HH:MM format.";
    let (h, m) = time.split_once(':').ok_or(invalid)?;
    if h.len() != 2 || m.len() != 2 || !h.bytes().chain(m.bytes()).all(|n| n.is_ascii_digit()) {
        return Err(invalid.into());
    }
    let (h, m) = (
        h.parse::<u8>().map_err(|_| invalid)?,
        m.parse::<u8>().map_err(|_| invalid)?,
    );
    if h > 23 || m > 59 {
        return Err(invalid.into());
    }
    Ok(format!("{m} {h} * * *"))
}
fn mapped(id: &str, from: &str, to: &str) -> String {
    let suffix = id
        .strip_prefix(from)
        .and_then(|s| s.strip_prefix('-'))
        .unwrap_or(id);
    format!("{to}-{suffix}")
}
fn layout(f: &mut Factory, boards: &[Board], to: &str) {
    let map = |id: &str| mapped(id, &f.id, to);
    let mut targets = HashMap::new();
    for (kind, id) in f
        .agents
        .iter()
        .map(|a| ("agent", &a.id))
        .chain(boards.iter().map(|b| ("board", &b.id)))
    {
        targets.insert(format!("{kind}:{id}"), format!("{kind}:{}", map(id)));
    }
    if let Some(p) = f.layout.get_mut("positions").and_then(Value::as_object_mut) {
        *p = std::mem::take(p)
            .into_iter()
            .map(|(k, v)| (targets.remove(&k).unwrap_or(k), v))
            .collect();
    }
    if let Some(p) = f
        .layout
        .get_mut("agentAvatars")
        .and_then(Value::as_object_mut)
    {
        *p = std::mem::take(p)
            .into_iter()
            .map(|(k, v)| (map(&k), v))
            .collect();
    }
    if let Some(items) = f
        .layout
        .get_mut("annotations")
        .and_then(Value::as_array_mut)
    {
        for item in items {
            if item["type"] == "metric" {
                if let Some(id) = item["agentId"].as_str() {
                    item["agentId"] = json!(map(id));
                }
                if let Some(id) = item["metric"].as_str() {
                    item["metric"] = json!(map(id));
                }
            }
        }
    }
}

// Expand once. Keep worker placeholders, literal prose and unknown fields intact.
fn fill(
    text: &str,
    vars: &HashMap<String, String>,
    ids: &HashMap<String, String>,
) -> Result<String, String> {
    let mut out = String::new();
    let mut rest = text;
    loop {
        let (plain, tokens) = rest.split_once("{{").unwrap_or((rest, ""));
        for part in
            plain.split_inclusive(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
        {
            let key =
                part.trim_end_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_');
            // Rebind qualified channel IDs in free-form routing instructions.
            if key.contains('-')
                && let Some(id) = ids.get(key)
            {
                out.push_str(id);
                out.push_str(&part[key.len()..]);
            } else {
                out.push_str(part);
            }
        }
        if plain.len() == rest.len() {
            break;
        }
        let Some((token, tail)) = tokens.split_once("}}") else {
            out.push_str("{{");
            out.push_str(tokens);
            break;
        };
        if let Some(value) = vars.get(token) {
            out.push_str(value);
        } else {
            out.push_str("{{");
            out.push_str(token);
            out.push_str("}}");
        }
        if out.len() > crate::engine::LIMIT {
            return Err("Expanded template field exceeds 64 KiB.".into());
        }
        rest = tail;
    }
    Ok(out)
}

fn render(
    t: &FactoryTemplate,
    id: &str,
    name: &str,
    b: &Binding,
) -> Result<(Factory, Vec<Board>), String> {
    let mut f = t.source.clone();
    let mut boards = t.boards.clone();
    layout(&mut f, &boards, id);
    let map = |key: &str| mapped(key, &t.source.id, id);
    let ids: HashMap<_, _> = boards
        .iter()
        .map(|board| (board.id.clone(), map(&board.id)))
        .collect();
    let mut replacements = HashMap::from([
        ("factory".into(), name.to_string()),
        ("repository".into(), b.repository.clone()),
        ("sentry".into(), b.sentry.clone()),
    ]);
    for (key, value) in &ids {
        replacements.insert(format!("board:{key}"), value.clone());
    }
    if let Some(items) = t.source.layout["annotations"].as_array() {
        for item in items {
            if let Some(metric) = item["metric"].as_str() {
                replacements.insert(
                    format!("metrics.{metric}"),
                    format!("{{{{metrics.{}}}}}", map(metric)),
                );
            }
        }
    }
    let expand = |s: &str| fill(s, &replacements, &ids);
    let triggers = |items: &mut Vec<Trigger>| -> Result<(), String> {
        schedules(items);
        for tr in items {
            tr.id = map(&tr.id);
            tr.task = expand(&tr.task)?;
            if !b.time.is_empty() {
                tr.cron = cron(&b.time)?;
            }
            if !b.timezone.is_empty() {
                tr.timezone.clone_from(&b.timezone);
            }
        }
        Ok(())
    };
    for board in &mut boards {
        board.id = map(&board.id);
        board.name = expand(&board.name)?;
        triggers(&mut board.triggers)?;
    }
    for agent in &mut f.agents {
        agent.id = map(&agent.id);
        agent.enabled = false;
        agent.runtime_mode = Default::default();
        agent.name = expand(&agent.name)?;
        agent.instructions = expand(&agent.instructions)?;
        for board in agent.watches.iter_mut().chain(&mut agent.outputs) {
            *board = map(board);
        }
        triggers(&mut agent.triggers)?;
    }
    f.id = id.into();
    f.name = name.into();
    f.binding = Some(b.clone());
    Ok((f, boards))
}

// A three-way comparison retains project overrides, local additions and removals.
// Never remove live resources or propagate grants, connection settings or activation.
fn merge_triggers(local: &mut Vec<Trigger>, old: &[Trigger], new: Vec<Trigger>) {
    for n in new {
        if let Some(o) = old.iter().find(|o| o.id == n.id) {
            if let Some(l) = local
                .iter_mut()
                .find(|l| l.id == n.id && l.kind == "schedule")
            {
                if l.task == o.task {
                    l.task = n.task;
                }
                if l.cron == o.cron {
                    l.cron = n.cron;
                }
                if l.timezone == o.timezone {
                    l.timezone = n.timezone;
                }
            }
        } else {
            local.push(n);
        }
    }
}
fn merge_agent(l: &mut Agent, o: &Agent, n: Agent) {
    if l.name == o.name {
        l.name = n.name;
    }
    if l.instructions == o.instructions {
        l.instructions = n.instructions;
    }
    if l.watches == o.watches {
        l.watches = n.watches;
    }
    if l.outputs == o.outputs {
        l.outputs = n.outputs;
    }
    if l.agent_routing == o.agent_routing {
        l.agent_routing = n.agent_routing;
    }
    if l.auto_settle == o.auto_settle {
        l.auto_settle = n.auto_settle;
    }
    merge_triggers(&mut l.triggers, &o.triggers, n.triggers);
}

// Merge maps by key so moving one station does not hide other layout changes.
fn merge_layout(local: &mut Value, old: &Value, new: &Value) {
    if local == old {
        *local = new.clone();
        return;
    }
    if let (Some(l), Some(n)) = (local.as_object_mut(), new.as_object()) {
        for (k, v) in n {
            if let Some(value) = l.get_mut(k) {
                merge_layout(value, &old[k], v);
            } else if old.get(k).is_none() {
                l.insert(k.clone(), v.clone());
            }
        }
    }
}
fn appearances(workspace: &str, f: &mut Factory) -> Result<(), String> {
    if !f.layout.is_null() && !f.layout.is_object() {
        return Ok(());
    }
    let ids: Vec<_> = f
        .agents
        .iter()
        .filter(|a| {
            f.layout["agentAvatars"][&a.id]["icon"].is_null()
                && f.layout["agentAvatars"][&a.id]["color"].is_null()
        })
        .map(|a| a.id.clone())
        .collect();
    for id in ids {
        super::super::avatars::assign_avatar(workspace, f, &id)?;
    }
    Ok(())
}
fn publish(ws: &mut Workspace, id: &str) -> Result<String, String> {
    let index = ws
        .templates
        .iter()
        .position(|t| t.id == id)
        .ok_or("Unknown template.")?;
    let old = &ws.templates[index];
    let new = capture(ws, &old.source.id, id.into(), old.name.clone())?;
    let mut changed = vec![];
    for f in &mut ws.factories {
        let Some(binding) = f.binding.as_ref().filter(|b| b.template == id) else {
            continue;
        };
        if f.id == old.source.id {
            continue;
        }
        let (before, base) = render(old, &f.id, &f.name, binding)?;
        let (after, next) = render(&new, &f.id, &f.name, binding)?;
        for board in next {
            if let Some(o) = base.iter().find(|o| o.id == board.id) {
                if let Some(l) = ws.boards.iter_mut().find(|l| l.id == board.id) {
                    if l.name == o.name {
                        l.name = board.name;
                    }
                    merge_triggers(&mut l.triggers, &o.triggers, board.triggers);
                }
            } else {
                ws.boards.push(board);
            }
        }
        for a in after.agents {
            if let Some(o) = before.agents.iter().find(|o| o.id == a.id) {
                if let Some(l) = f.agents.iter_mut().find(|l| l.id == a.id) {
                    merge_agent(l, o, a);
                }
            } else {
                f.agents.push(a);
            }
        }
        merge_layout(&mut f.layout, &before.layout, &after.layout);
        appearances(&ws.id, f)?;
        changed.push(f.id.clone());
    }
    let summary = format!(
        "Publish {} from {} · {} linked factories [{}] · keep local overrides, activation and existing resources",
        new.name,
        new.source.id,
        changed.len(),
        changed.join(", ")
    );
    ws.templates[index] = new;
    Ok(summary)
}

pub(crate) fn apply(ws: &mut Workspace, edit: Edit) -> Result<String, String> {
    match edit {
        Edit::Save { factory, id, name } => {
            if id == "maintenance" || ws.templates.iter().any(|t| t.id == id) {
                return Err("Choose an unused template ID.".into());
            }
            let snapshot = capture(ws, &factory, id, name)?;
            let summary = format!(
                "Save {} as template {} · {} agents, {} boards",
                factory,
                snapshot.name,
                snapshot.source.agents.len(),
                snapshot.boards.len()
            );
            ws.templates.push(snapshot);
            Ok(summary)
        }
        Edit::Update { template } => publish(ws, &template),
        Edit::Create {
            template,
            id,
            name,
            repository,
            sentry,
            time,
            timezone,
            project,
            environment,
            model,
        } => {
            if name.len() > 256 || id.len() > 96 || sentry.as_ref().is_some_and(|s| s.len() > 1024)
            {
                return Err("Use a short factory name, ID and Sentry project list.".into());
            }
            let first = template == "maintenance" && !ws.templates.iter().any(|t| t.id == template);
            let builtin = maintenance();
            let t = if first {
                &builtin
            } else {
                ws.templates
                    .iter()
                    .find(|t| t.id == template)
                    .ok_or("Unknown factory template.")?
            };
            let maintenance = template == "maintenance"
                || t.source.binding.as_ref().is_some_and(|b| b.maintenance);
            let b = Binding {
                maintenance,
                template: template.clone(),
                repository: repository.unwrap_or_default(),
                sentry: sentry.unwrap_or_default(),
                time: time.unwrap_or_else(|| {
                    if maintenance {
                        "21:00".into()
                    } else {
                        String::new()
                    }
                }),
                timezone: timezone.unwrap_or_else(|| {
                    if maintenance {
                        "America/Montevideo".into()
                    } else {
                        String::new()
                    }
                }),
            };
            if (maintenance || !b.repository.is_empty()) && !slug_pair(&b.repository) {
                return Err("Enter a repository as owner/repo.".into());
            }
            if (maintenance || !b.sentry.is_empty())
                && !b.sentry.split(',').all(|s| slug_pair(s.trim()))
            {
                return Err(
                    "Enter Sentry projects as organization/project, separated by commas.".into(),
                );
            }
            if !b.time.is_empty() {
                cron(&b.time)?;
            }
            let (mut f, boards) = render(t, &id, &name, &b)?;
            match (environment, project, model) {
                (Some(env), Some(repo), Some(m))
                    if !env.trim().is_empty()
                        && !repo.trim().is_empty()
                        && serde_json::from_str::<[String; 2]>(&m)
                            .is_ok_and(|ids| ids.iter().all(|v| !v.trim().is_empty())) =>
                {
                    for a in &mut f.agents {
                        a.provider = "t3-connect".into();
                        a.environment.clone_from(&env);
                        a.repo.clone_from(&repo);
                        a.model.clone_from(&m);
                        a.reasoning_effort = None;
                    }
                }
                (None, None, None) => {}
                _ => return Err("Choose a T3 environment, project and model together.".into()),
            }
            let summary = format!(
                "Create {name} from {} · {} disabled agents, {} independent boards · schedules paused",
                t.name,
                f.agents.len(),
                boards.len()
            );
            appearances(&ws.id, &mut f)?;
            ws.boards.extend(boards);
            ws.factories.push(f);
            if first {
                ws.templates.push(capture(ws, &id, template, builtin.name)?);
            }
            Ok(summary)
        }
    }
}
