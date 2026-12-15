mod image;
mod workspace;
use clap::{Parser, Subcommand};
use factory::{
    model::{Config, Workspace, render},
    runtime::{Status, Task},
    service::{Action, Service, Template},
    triggers,
};
use serde_json::{Value, json};
use std::{io::Write, path::PathBuf};

#[derive(Parser)]
#[command(version, about = "Factory • Build and run workspaces of agents")]
struct Cli {
    /// Path to a versioned factory definition
    #[arg(
        long,
        global = true,
        default_value = "factory.yaml",
        env = "FACTORY_CONFIG"
    )]
    config: PathBuf,
    /// Print machine-readable results and errors
    #[arg(long, global = true)]
    json: bool,
    /// Select a workspace by ID
    #[arg(short, long, global = true, env = "FACTORY_WORKSPACE")]
    workspace: Option<String>,
    #[command(subcommand)]
    command: Command,
}
#[derive(Subcommand)]
enum Command {
    /// Review local model grants and agent fingerprints on this host
    AgentGrants,
    /// Allow future tasks for the reviewed agent to use this host's model
    GrantAgent {
        agent: String,
        #[arg(long)]
        fingerprint: String,
        #[arg(long)]
        confirm: bool,
    },
    /// Block future local model calls for an agent
    RevokeAgent { agent: String },
    /// Plan and review factory changes with your local chat client
    Chat {
        #[command(subcommand)]
        request: factory::service::chat::Request,
    },
    /// Connect a Factory board to Slack, Linear, GitHub or Jira via Vercel Board
    Board {
        #[command(subcommand)]
        command: BoardCommand,
    },
    /// Manage inline images in a factory's canvas layout
    Image {
        #[command(subcommand)]
        command: image::Image,
    },
    /// Open the original factory.json pipeline editor on port 4141
    Legacy,
    /// Serve Factory tools over MCP stdio (use serve separately for background workers)
    Mcp {
        /// Expose only state, schema, templates, diagnostics, validation, preview and simulation
        #[arg(long)]
        read_only: bool,
    },
    /// Serve the local API, signed hooks, schedules and workers
    Serve {
        #[arg(long, default_value_t = 4141)]
        port: u16,
        #[arg(long,default_value_t=2,value_parser=clap::value_parser!(u8).range(1..=32))]
        workers: u8,
        /// Disable account checks for a trusted, single-user local instance
        #[arg(long)]
        local_no_auth: bool,
    },
    /// List, create, or update workspaces in this project
    Workspace {
        #[command(subcommand)]
        command: Option<workspace::WorkspaceCommand>,
    },
    /// List members and outstanding workspace invitations
    Members,
    /// Generate a single-use invitation token to share privately
    Invite {
        email: String,
        #[arg(long, default_value="viewer", value_parser=["admin", "editor", "viewer"])]
        role: String,
    },
    /// Revoke an unused invitation by ID
    Revoke { id: String },
    /// Change the workspace role of an existing member by user ID
    SetRole {
        id: String,
        #[arg(long, value_parser=["admin", "editor", "viewer"])]
        role: String,
    },
    /// Remove a member from this workspace by user ID
    RemoveMember { id: String },
    /// Inspect workspace readiness and outstanding tasks without running agents
    Doctor,
    /// Post a task on a shared workspace board
    Enqueue {
        board: String,
        input: String,
        #[arg(long)]
        key: Option<String>,
    },
    /// Queue a task for one specific agent
    Run {
        agent: String,
        input: String,
        #[arg(long)]
        key: Option<String>,
    },
    /// Process queued tasks without the scheduler. Use -w to limit the workspace
    Work {
        #[arg(long, default_value_t = 100)]
        limit: usize,
    },
    /// List task previews or inspect one task. Add --json for full history and snapshot
    #[command(alias = "status")]
    Tasks { task: Option<String> },
    /// Release a reviewed result, optionally editing it
    Approve(Review),
    /// End the task without publishing successors
    Reject(Review),
    /// Return a draft to its agent with feedback
    Changes(Review),
    /// Supply a result for a manual agent
    Answer(Review),
    /// Requeue a failed task
    Retry(Review),
    /// Stop new claims and scheduled runs in a workspace
    Pause,
    /// Resume a paused workspace
    Resume,
    /// Send a JSON action from stdin using the same contract as the local API
    #[command(name = "command")]
    Dispatch,
    /// Write a starter definition without overwriting existing work
    Init {
        /// Starter project to write
        #[arg(long, value_enum, default_value = "support")]
        template: Template,
    },
    /// Print a standalone starter workspace as YAML or use --json for the API response
    Template { template: Template },
    /// Check IDs, shared boards, routes, triggers and cycles
    Validate,
    /// Describe each agent and the boards it reads and writes
    Plan,
    /// Print MCP JSON or install the skill and MCP for a named client
    Connect {
        #[arg(value_enum)]
        client: Option<factory::service::agent_install::Client>,
        /// Allow edits, live runs and approvals across this entire project
        #[arg(long, requires = "client")]
        write: bool,
    },
    /// Generate JSON Schema for editors and coding agents
    Schema,
    /// Forecast five runs of a five-field cron expression
    Preview {
        cron: String,
        #[arg(long, default_value = "UTC")]
        timezone: String,
    },
    /// Render one agent locally without invoking tools, posting tasks or using credentials
    Simulate { agent: String, input: String },
}

#[derive(clap::Args)]
struct Review {
    task: String,
    /// Version shown by factory tasks. A stale decision will be rejected.
    #[arg(long)]
    version: u64,
    #[arg(default_value = "")]
    text: String,
}

use factory::service::board_sync;
#[derive(Subcommand)]
enum BoardCommand {
    #[command(flatten)]
    Managed(board_sync::Request),
    /// Run the local listener for one remote Board channel until stopped
    Run(board_sync::BridgeArgs),
}

pub async fn run() -> Result<(), String> {
    let machine = std::env::args_os().any(|a| a == "--json");
    let args = std::env::args_os().collect::<Vec<_>>();
    let use_legacy = std::path::Path::new("factory.json").exists()
        && (!crate::editor::embedded() || !std::path::Path::new("factory.yaml").exists())
        && std::env::var_os("FACTORY_CONFIG").is_none();
    let default = if use_legacy { "legacy" } else { "serve" };
    let fallback = (args.len() == 1).then(|| std::ffi::OsString::from(default));
    let cli = match Cli::try_parse_from(args.into_iter().chain(fallback)) {
        Ok(cli) => cli,
        Err(e) if machine && e.use_stderr() => {
            return Err(json!({"error":e.to_string()}).to_string());
        }
        Err(e) => e.exit(),
    };
    if matches!(cli.command, Command::Legacy) {
        return crate::legacy().await.map_err(|e| e.to_string());
    }
    if let Command::Mcp { read_only } = cli.command {
        return crate::mcp::start(Service::open(&cli.config)?, read_only).await;
    }
    match execute(&cli).await {
        Ok((value, plain)) => {
            if cli.json {
                println!("{value}")
            } else if plain.is_empty() {
                println!("{}", serde_json::to_string_pretty(&value).unwrap())
            } else {
                println!("{plain}")
            }
            Ok(())
        }
        Err(e) if cli.json => Err(json!({"error":e}).to_string()),
        Err(e) => Err(e),
    }
}

type Output = Result<(Value, String), String>;
async fn execute(cli: &Cli) -> Output {
    match &cli.command {
        Command::Serve {
            port,
            workers,
            local_no_auth,
        } => {
            crate::server::serve(Service::open(&cli.config)?, *port, *workers, *local_no_auth)
                .await?;
            return Ok((json!({"stopped":true}), "Stopped.".into()));
        }
        Command::Connect { client, write } => {
            if let Some(client) = client {
                let report = Service::execute_at(
                    &cli.config,
                    Action::InstallAgent {
                        client: *client,
                        write: *write,
                    },
                )?;
                let summary = if report["registered"] == true {
                    "Installed the Factory skill and verified MCP. Start a new chat to use Factory."
                        .into()
                } else {
                    format!(
                        "Installed the Factory skill. Ask T3 Code to register this project server with t3_mcp_server_update:\n{report}"
                    )
                };
                return Ok((report, summary));
            }
            return Ok((
                Service::execute_at(&cli.config, Action::Connection)?,
                String::new(),
            ));
        }
        Command::Board {
            command: BoardCommand::Managed(request),
        } => {
            return Ok((
                Service::execute_at(
                    &cli.config,
                    Action::BoardSync {
                        request: Box::new(request.clone()),
                    },
                )?,
                String::new(),
            ));
        }
        Command::Board {
            command: BoardCommand::Run(args),
        } => {
            board_sync::run_bridge(&cli.config, cli.workspace.as_deref(), args)?;
            return Ok((json!({"stopped":true}), "Stopped.".into()));
        }
        Command::Dispatch => {
            let action: Action =
                serde_json::from_reader(std::io::stdin().lock()).map_err(|e| e.to_string())?;
            return Ok((Service::execute_at(&cli.config, action)?, String::new()));
        }
        Command::Template { template } => {
            let report = Service::execute_at(
                &cli.config,
                Action::Template {
                    template: *template,
                },
            )?;
            let plain = if cli.json {
                String::new()
            } else {
                serde_yaml_ng::to_string(&report["workspace"]).map_err(|e| e.to_string())?
            };
            return Ok((report, plain));
        }
        Command::Init { template } => {
            let mut f = std::fs::File::create_new(&cli.config)
                .map_err(|e| format!("{}: {e}", cli.config.display()))?;
            f.write_all(template.definition())
                .map_err(|e| e.to_string())?;
            return Ok((
                json!({"path":cli.config}),
                format!("Created {}. Try factory plan.", cli.config.display()),
            ));
        }
        Command::Schema => return Ok((json!(schemars::schema_for!(Config)), String::new())),
        Command::Preview { cron, timezone } => {
            let times = triggers::preview(cron, timezone, chrono::Utc::now().timestamp(), 5)?;
            return Ok((json!({"times":times}), times.join("\n")));
        }
        _ => {}
    }
    let config = Config::load(&cli.config)?;
    if let Command::Workspace { command } = &cli.command {
        return workspace::execute(cli, config, command.as_ref());
    }
    let selected = cli
        .workspace
        .as_deref()
        .map(|id| config.workspace(id))
        .transpose()?;
    match &cli.command {
        Command::Validate => {
            let n = config.workspaces.len();
            Ok((
                json!({"valid":true,"workspaces":n}),
                format!("Valid · {} · {n} workspace(s)", cli.config.display()),
            ))
        }
        Command::Plan => {
            let mut lines = vec![];
            let mut ws = vec![];
            for w in &config.workspaces {
                if selected.is_some_and(|s| s.id != w.id) {
                    continue;
                }
                ws.push(w);
                lines.push(format!("{}  /  {}", w.name, w.id));
                for board in &w.boards {
                    for t in &board.triggers {
                        let detail = if t.kind == "schedule" {
                            format!("{} · {}", t.cron, t.timezone)
                        } else {
                            format!("/hooks/{}/{}", w.id, t.id)
                        };
                        lines.push(format!(
                            "  {} · {detail}{} → #{}",
                            t.kind,
                            if t.enabled { "" } else { " [off]" },
                            board.id
                        ));
                    }
                }
                for f in &w.factories {
                    lines.push(format!("  {}", f.name));
                    for a in &f.agents {
                        let gate = if a.approval { " → review" } else { "" };
                        let active = if a.enabled { "" } else { " [off]" };
                        lines.push(format!(
                            "    {} → {} ({}){active}{gate} → {}",
                            if a.watches.is_empty() {
                                "on demand".to_string()
                            } else {
                                a.watches.join(", ")
                            },
                            a.id,
                            a.provider,
                            if a.outputs.is_empty() {
                                "done".to_string()
                            } else {
                                a.outputs.join(", ")
                            }
                        ));
                        for t in &a.triggers {
                            let detail = if t.kind == "schedule" {
                                format!("{} · {}", t.cron, t.timezone)
                            } else {
                                format!("/hooks/{}/{}", w.id, t.id)
                            };
                            lines.push(format!(
                                "      {} · {}{}",
                                t.kind,
                                detail,
                                if t.enabled { "" } else { " [off]" }
                            ));
                        }
                    }
                }
                let labels = w.idle_boards();
                for board in &w.boards {
                    if let Some(reason) = labels.get(board.id.as_str()) {
                        lines.push(format!("  #{} · {reason} · tasks stay queued", board.id));
                    }
                }
            }
            Ok((
                json!({"version":config.version,"workspaces":ws}),
                lines.join("\n"),
            ))
        }
        Command::Simulate { agent, input } => {
            let workspace = selected
                .or_else(|| (config.workspaces.len() == 1).then(|| &config.workspaces[0]))
                .ok_or("Select a workspace with -w <id>. See factory plan.")?;
            let a = workspace.agent(agent)?;
            let output = render(a, input)?;
            Ok((
                json!({"output":output,"approval":a.approval,"outputs":a.outputs}),
                output,
            ))
        }
        Command::Work { limit } => {
            let app = Service::open(&cli.config)?;
            let mut processed = 0;
            while processed < *limit {
                let mut current = app.config()?;
                if let Some(scope) = selected {
                    current.workspace(&scope.id)?;
                    current.workspaces.retain(|ws| ws.id == scope.id);
                }
                if !app.runtime.tick(&current, &app.sessions).await? {
                    break;
                }
                processed += 1;
            }
            Ok((
                json!({"processed":processed}),
                format!("Processed {processed} task(s)."),
            ))
        }
        _ => {
            let ws = selected
                .or_else(|| (config.workspaces.len() == 1).then(|| &config.workspaces[0]))
                .ok_or("Select a workspace with -w <id>. See factory plan.")?;
            let permission = match &cli.command {
                Command::AgentGrants => Some(Action::AgentGrants {
                    base: None,
                    workspace: ws.id.clone(),
                }),
                Command::GrantAgent {
                    agent,
                    fingerprint,
                    confirm,
                } => Some(Action::GrantAgent {
                    workspace: ws.id.clone(),
                    agent: agent.clone(),
                    fingerprint: fingerprint.clone(),
                    confirm: *confirm,
                }),
                Command::RevokeAgent { agent } => Some(Action::RevokeAgent {
                    workspace: ws.id.clone(),
                    agent: agent.clone(),
                }),
                _ => None,
            };
            if let Some(action) = permission {
                return Ok((Service::execute_at(&cli.config, action)?, String::new()));
            }
            if let Command::Chat { request } = &cli.command {
                let value = Service::execute_at(
                    &cli.config,
                    Action::Chat {
                        workspace: ws.id.clone(),
                        request: Box::new(request.clone()),
                    },
                )?;
                let mut summary = String::new();
                if let Some(turns) = value["turns"].as_array() {
                    let thread = value["thread"]["id"].as_str().unwrap_or("");
                    if matches!(request, factory::service::chat::Request::Send { .. })
                        && let Some(failure) = turns.last().filter(|t| t["status"] == "failed")
                    {
                        return Err(format!(
                            "{} (chat {thread})",
                            display_text(failure["answer"].as_str().unwrap_or("Send failed."))
                        ));
                    }
                    let selected = match request {
                        factory::service::chat::Request::Read { .. } => turns.as_slice(),
                        _ => turns.last_chunk::<1>().map_or(&[][..], |v| &v[..]),
                    };
                    for turn in selected {
                        let id = turn["id"].as_str().unwrap_or("");
                        let status = turn["status"].as_str().unwrap_or("");
                        let user = display_text(turn["text"].as_str().unwrap_or(""));
                        let answer = display_text(turn["answer"].as_str().unwrap_or(""));
                        summary.push_str(&format!(
                            "You · {user}\nFactory · {answer}\nThread {thread} · {id} · {status}\n"
                        ));
                        if let Some(details) = turn["details"].as_str() {
                            summary.push_str(&format!("{details}\n"));
                        }
                        if status == "proposed" {
                            summary.push_str(&format!(
                                "To apply, run factory chat apply -w {} {thread} {id}\n",
                                ws.id
                            ));
                        }
                    }
                }
                return Ok((value, summary));
            }
            if let Command::Image { command } = &cli.command {
                return image::execute(cli, &config, &ws.id, command);
            }
            if matches!(cli.command, Command::Doctor) {
                let report = Service::execute_at(
                    &cli.config,
                    Action::Doctor {
                        workspace: ws.id.clone(),
                    },
                )?;
                let mut lines = vec![format!("Factory doctor · {}", ws.id)];
                for check in report["checks"].as_array().unwrap() {
                    let level = check["level"].as_str().unwrap().to_uppercase();
                    let target = check["target"].as_str().unwrap();
                    let message = check["message"].as_str().unwrap();
                    lines.push(format!("{level:7}  {target}  {}", display_text(message)));
                }
                return Ok((report, lines.join("\n")));
            }
            operate(cli, Service::open(&cli.config)?, ws)
        }
    }
}

fn operate(cli: &Cli, app: Service, ws: &Workspace) -> Output {
    let workspace = ws.id.clone();
    use self::Command::*;
    let decision = |d: &Review| factory::service::Decision {
        workspace: workspace.clone(),
        task: d.task.clone(),
        version: d.version,
        text: d.text.clone(),
    };
    let action = match &cli.command {
        Enqueue { board, input, key } => Action::Enqueue {
            workspace,
            board: board.clone(),
            input: input.clone(),
            key: key.clone(),
        },
        Run { agent, input, key } => Action::Run {
            workspace,
            agent: agent.clone(),
            input: input.clone(),
            key: key.clone(),
        },
        Members => Action::Members { workspace },
        Invite { email, role } => Action::Invite {
            workspace,
            email: email.clone(),
            role: role.clone(),
        },
        Revoke { id } => Action::Revoke {
            workspace,
            id: id.clone(),
        },
        SetRole { id, role } => Action::SetRole {
            workspace,
            id: id.clone(),
            role: role.clone(),
        },
        RemoveMember { id } => Action::RemoveMember {
            workspace,
            id: id.clone(),
        },
        Pause => Action::Pause { workspace },
        Resume => Action::Resume { workspace },
        Approve(d) => Action::Approve(decision(d)),
        Reject(d) => Action::Reject(decision(d)),
        Changes(d) => Action::Changes(decision(d)),
        Answer(d) => Action::Answer(decision(d)),
        Retry(d) => Action::Retry(decision(d)),
        Tasks { task: Some(id) } => {
            let task = app.runtime.task(&workspace, id)?;
            let plain = if cli.json {
                String::new()
            } else {
                detail(cli, ws, &app, &task)?
            };
            return Ok((json!(task), plain));
        }
        Tasks { task: None } => {
            let tasks: Vec<_> = app
                .runtime
                .tasks()?
                .into_iter()
                .filter(|t| t.workspace == workspace)
                .collect();
            let plain = if cli.json {
                String::new()
            } else {
                list(cli, ws, &tasks)
            };
            return Ok((json!(tasks), plain));
        }
        _ => unreachable!(),
    };
    let value = app.execute(action)?;
    let plain = if let Some(token) = value["token"].as_str() {
        format!("Share this single-use invitation token privately.\n{token}")
    } else if value["ok"] == true {
        "Workspace access updated.".to_owned()
    } else if value["members"].is_array() {
        workspace::members(&ws.id, &value)
    } else if let Some(id) = value["id"].as_str() {
        format!(
            "{id}  v{}  {}",
            value["version"],
            value["status"].as_str().unwrap()
        )
    } else if value["paused"] == true {
        "Workspace paused.".into()
    } else {
        "Workspace resumed.".into()
    };
    Ok((value, plain))
}

// Task text may come from a webhook. Keep terminal control characters and
// bidirectional overrides out of human output. JSON retains the original data.
fn display_text(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\n' => c,
            '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => ' ',
            _ if c.is_control() => ' ',
            _ => c,
        })
        .collect()
}

fn prefix(cli: &Cli, workspace: &str) -> String {
    let mut command = "factory".to_owned();
    if cli.config != std::path::Path::new("factory.yaml") {
        let path = display_text(&cli.config.to_string_lossy()).replace('\'', "'\\''");
        command.push_str(&format!(" --config='{path}'"));
    }
    format!("{command} --workspace={workspace}")
}

fn status(status: Status) -> &'static str {
    match status {
        Status::Queued => "Queued",
        Status::Running => "Running",
        Status::Answer => "Needs answer",
        Status::Review => "Review",
        Status::Completed => "Completed",
        Status::Rejected => "Rejected",
        Status::Failed => "Failed",
    }
}

fn list(cli: &Cli, ws: &Workspace, tasks: &[Task]) -> String {
    let workspace = &ws.id;
    let command = prefix(cli, workspace);
    let labels = ws.idle_boards();
    if tasks.is_empty() {
        return format!(
            "No tasks in {workspace}. See available boards and agents with {command} plan."
        );
    }
    let mut lines = vec![];
    for task in tasks {
        let title = display_text(&task.input)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let mut chars = title.chars();
        let mut preview: String = chars.by_ref().take(64).collect();
        if chars.next().is_some() {
            preview.push('…');
        }
        let mut route = vec![];
        if !task.board.is_empty() {
            let mut board = format!("#{}", task.board);
            if task.agent.is_empty()
                && let Some(reason) = labels.get(task.board.as_str())
            {
                board.push_str(&format!(" · {reason}"));
            }
            route.push(board);
        } else if let Some(source) = task.history.first() {
            route.push(display_text(&source.text));
        }
        if !task.agent.is_empty() {
            route.push(task.agent.clone());
        }
        lines.push(format!(
            "{:<12}  {preview}\n              {} · v{} · {}",
            status(task.status),
            task.id,
            task.version,
            route.join(" → ")
        ));
    }
    lines.push(format!("\nInspect a task with {command} tasks <id>"));
    lines.join("\n")
}

fn detail(cli: &Cli, ws: &Workspace, app: &Service, task: &Task) -> Result<String, String> {
    let command = prefix(cli, &ws.id);
    let revision = format!("{} --version {}", task.id, task.version);
    let mut lines = vec![format!(
        "{} · {} · v{} · {}",
        ws.id,
        task.id,
        task.version,
        status(task.status)
    )];
    if let Some(event) = task.history.first() {
        lines.push(display_text(&event.text));
    }
    if !task.board.is_empty() {
        lines.push(format!("Board    #{}", task.board));
    }
    if !task.parent.is_empty() {
        lines.push(format!("Parent   {command} tasks {}", task.parent));
    }
    if let Some(worker) = &task.snapshot {
        lines.push(format!(
            "Agent    {} / {} · {} · attempts {}",
            task.factory,
            task.agent,
            display_text(&worker.provider),
            task.attempt
        ));
        if !worker.outputs.is_empty() {
            lines.push(format!("Outputs  {}", worker.outputs.join(", ")));
        }
        if task.status == Status::Answer {
            lines.push(format!(
                "\nInstructions\n{}",
                display_text(&worker.instructions)
            ));
        }
    }
    lines.push(format!("\nInput\n{}", display_text(&task.input)));
    for (label, text) in [
        ("Requested changes", &task.feedback),
        (
            if task.status == Status::Review {
                "Draft"
            } else {
                "Output"
            },
            &task.output,
        ),
        ("Error", &task.error),
    ] {
        if !text.is_empty() {
            lines.push(format!("\n{label}\n{}", display_text(text)));
        }
    }
    match task.status {
        Status::Review => lines.push(format!(
            "\n{command} approve {revision}\n{command} changes {revision} \"Describe the changes\"\n{command} reject {revision}"
        )),
        Status::Answer => lines.push(format!("\n{command} answer {revision} \"Your answer\"")),
        Status::Failed => lines.push(format!("\nCheck for external effects before retrying.\n{command} retry {revision}")),
        Status::Rejected => {
            if let Some(event) = task.history.last().filter(|e| !e.text.is_empty()) {
                lines.push(format!("\nRejection reason\n{}",display_text(&event.text)));
            }
        }
        Status::Queued => {
            if app.runtime.paused()?.contains(&ws.id) {
                lines.push(format!("\nWorkspace paused. Resume with {command} resume"));
            } else if !task.agent.is_empty() && !ws.agent(&task.agent).is_ok_and(|a| a.enabled) {
                lines.push(format!("\nRestore or enable agent '{}' to process this task.",task.agent));
            } else if task.agent.is_empty() && !ws.boards.iter().any(|b| b.id == task.board) {
                lines.push(format!("\nRestore board #{} to make this task available.", task.board));
            } else if task.agent.is_empty() && let Some(label) = ws.idle_boards().get(task.board.as_str()) {
                lines.push(format!("\n#{} · {label} · tasks stay queued", task.board));
            } else {
                lines.push(format!("\nProcess pending work with {command} work"));
            }
        }
        Status::Completed if task.snapshot.as_ref().is_some_and(|a| !a.outputs.is_empty()) => {
            lines.push("\nHandoffs".into());
            for child in app.runtime.tasks()?.iter().filter(|t| t.workspace == ws.id && t.parent == task.id) {
                lines.push(format!("#{} · {} · {command} tasks {}",child.board,status(child.status),child.id));
            }
        }
        _ => {}
    }
    Ok(lines.join("\n"))
}
