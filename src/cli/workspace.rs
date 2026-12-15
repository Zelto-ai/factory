use super::{Action, Cli, Config, Output, Service, Template, Workspace, display_text};
use clap::{Args, Subcommand};
use factory::model::logo;
use serde_json::{Value, json};
use std::{fs::File, io::Read};

#[derive(Subcommand)]
pub(super) enum WorkspaceCommand {
    /// Show workspaces, including their IDs and logo choices
    List,
    /// Add an empty workspace or start with a template
    Create {
        /// Stable lowercase ID for the new workspace
        id: String,
        #[arg(long)]
        template: Option<Template>,
        #[command(flatten)]
        changes: Changes,
    },
    /// Edit a workspace in place without changing its ID or task history
    Update {
        /// Workspace ID. Can also be selected with -w
        id: Option<String>,
        #[command(flatten)]
        changes: Changes,
    },
}

#[derive(Args)]
pub(super) struct Changes {
    /// Display name (defaults to the ID on creation)
    #[arg(long)]
    name: Option<String>,
    /// gate, orbit, layers, spark, film, wave, or a PNG file up to 96 KiB and 256 × 256
    #[arg(long, value_name = "PRESET_OR_FILE", conflicts_with = "clear_logo")]
    logo: Option<String>,
    /// Remove the workspace logo
    #[arg(long)]
    clear_logo: bool,
}

fn read_logo(value: &str) -> Result<String, String> {
    if logo::PRESETS.contains(&value) {
        return Ok(value.into());
    }
    let file = File::open(value).map_err(|e| {
        format!(
            "Cannot open logo file ({e}). Choose a PNG file or a preset ({}).",
            logo::PRESETS.join(", ")
        )
    })?;
    let mut bytes = Vec::new();
    file.take(logo::MAX_PNG_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Cannot read logo file: {e}"))?;
    logo::from_png(&bytes)
}

fn line(ws: &Workspace) -> String {
    let logo = match ws.logo.as_str() {
        "" => "default",
        s if logo::PRESETS.contains(&s) => s,
        _ => "PNG",
    };
    format!(
        "{}  {}  ·  {logo}",
        ws.id,
        display_text(&ws.name).replace('\n', " ")
    )
}

pub(super) fn execute(cli: &Cli, base: Config, command: Option<&WorkspaceCommand>) -> Output {
    let mut config = base.clone();
    let (verb, ws, changes) = match command {
        None | Some(WorkspaceCommand::List) => {
            let list = if let Some(id) = &cli.workspace {
                std::slice::from_ref(base.workspace(id)?)
            } else {
                base.workspaces.as_slice()
            };
            return Ok((
                json!({"workspaces":list}),
                list.iter().map(line).collect::<Vec<_>>().join("\n"),
            ));
        }
        Some(WorkspaceCommand::Create {
            id,
            template,
            changes,
        }) => {
            let mut workspace = template
                .map(Template::workspace)
                .transpose()?
                .unwrap_or_default();
            workspace.id.clone_from(id);
            workspace.name.clone_from(id);
            config.workspaces.push(workspace);
            ("Created", config.workspaces.last_mut().unwrap(), changes)
        }
        Some(WorkspaceCommand::Update { id, changes }) => {
            if changes.name.is_none() && changes.logo.is_none() && !changes.clear_logo {
                return Err("Choose --name, --logo or --clear-logo.".into());
            }
            let id = id
                .as_ref()
                .or(cli.workspace.as_ref())
                .or_else(|| (base.workspaces.len() == 1).then(|| &base.workspaces[0].id))
                .ok_or("Select a workspace by ID. See factory workspace list.")?;
            let ws = config
                .workspaces
                .iter_mut()
                .find(|ws| ws.id == *id)
                .ok_or_else(|| format!("Unknown workspace '{id}'."))?;
            ("Updated", ws, changes)
        }
    };
    if let Some(name) = &changes.name {
        ws.name.clone_from(name);
    }
    if let Some(value) = &changes.logo {
        ws.logo = read_logo(value)?;
    } else if changes.clear_logo {
        ws.logo.clear();
    }
    let output = (json!({"workspace":ws}), format!("{verb} {}", line(ws)));
    Service::execute_at(&cli.config, Action::Save { base, config })?;
    Ok(output)
}

pub(super) fn members(workspace: &str, roster: &Value) -> String {
    let field = |row: &Value, key: &str| {
        display_text(row[key].as_str().unwrap_or_default()).replace('\n', " ")
    };
    let mut lines = vec![format!("Workspace · {workspace}")];
    for (key, heading) in [("members", "Members"), ("invites", "Pending invitations")] {
        let rows = roster[key].as_array().unwrap();
        lines.push(format!("\n{heading} ({})", rows.len()));
        for row in rows {
            let id = field(row, "id");
            let role = field(row, "role");
            let email = field(row, "email");
            let contact = if let Some(at) = row["expires"]
                .as_i64()
                .and_then(|ts| chrono::DateTime::from_timestamp(ts, 0))
            {
                format!("{email}  ·  expires {}", at.format("%Y-%m-%d %H:%M UTC"))
            } else {
                format!("{} <{email}>", field(row, "name"))
            };
            lines.push(format!("{id}  {role:6}  {contact}"));
        }
    }
    lines.join("\n")
}
