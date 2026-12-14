use clap::{Parser, Subcommand};
use factory::{
    model::{Config, render},
    service::{Action, Service},
    triggers,
};
use serde_json::{Value, json};
use std::{io::Write, path::PathBuf};

#[derive(Parser)]
#[command(version, about = "Zelto Factory • Build and run workspaces of agents")]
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
    /// Serve Factory tools over MCP stdio (use serve separately for background workers)
    Mcp {
        /// Expose only state, schema, validation, preview and simulation
        #[arg(long)]
        read_only: bool,
    },
    /// Serve the local API, signed hooks, schedules and workers
    Serve {
        #[arg(long, default_value_t = 4141)]
        port: u16,
        #[arg(long,default_value_t=2,value_parser=clap::value_parser!(u8).range(1..=32))]
        workers: u8,
    },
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
    /// Process available tasks until idle, without running the scheduler
    Work {
        #[arg(long, default_value_t = 100)]
        limit: usize,
    },
    /// List tasks or inspect one task with history and its definition snapshot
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
    Init,
    /// Check IDs, shared boards, routes, triggers and cycles
    Validate,
    /// Describe each agent and the boards it reads and writes
    Plan,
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

pub async fn run() -> Result<(), String> {
    let machine = std::env::args_os().any(|a| a == "--json");
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        Err(e) if machine && e.use_stderr() => {
            return Err(json!({"error":e.to_string()}).to_string());
        }
        Err(e) => e.exit(),
    };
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
        Command::Serve { port, workers } => {
            crate::server::serve(Service::open(&cli.config)?, *port, *workers).await?;
            return Ok((json!({"stopped":true}), "Stopped.".into()));
        }
        Command::Dispatch => {
            let action: Action =
                serde_json::from_reader(std::io::stdin().lock()).map_err(|e| e.to_string())?;
            return Ok((Service::open(&cli.config)?.execute(action)?, String::new()));
        }
        Command::Init => {
            let mut f = std::fs::File::create_new(&cli.config)
                .map_err(|e| format!("{}: {e}", cli.config.display()))?;
            f.write_all(include_bytes!("../factory.yaml"))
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
            if selected.is_some() {
                return Err("Work polls all unpaused workspaces. Remove -w to continue.".into());
            }
            let app = Service::open(&cli.config)?;
            let mut processed = 0;
            while processed < *limit && app.runtime.tick(&app.config()?, &app.sessions).await? {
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
            operate(cli, Service::open(&cli.config)?, ws.id.clone())
        }
    }
}

fn operate(cli: &Cli, app: Service, workspace: String) -> Output {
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
        Pause => Action::Pause { workspace },
        Resume => Action::Resume { workspace },
        Approve(d) => Action::Approve(decision(d)),
        Reject(d) => Action::Reject(decision(d)),
        Changes(d) => Action::Changes(decision(d)),
        Answer(d) => Action::Answer(decision(d)),
        Retry(d) => Action::Retry(decision(d)),
        Tasks { task: Some(id) } => {
            return Ok((json!(app.runtime.task(&workspace, id)?), String::new()));
        }
        Tasks { task: None } => {
            let tasks: Vec<_> = app
                .runtime
                .tasks()?
                .into_iter()
                .filter(|t| t.workspace == workspace)
                .collect();
            let mut rows = vec![format!(
                "{:32}  {:4} {:10} {:14} {}",
                "TASK", "VER", "STATUS", "BOARD", "AGENT"
            )];
            for t in &tasks {
                rows.push(format!(
                    "{}  {:<4} {:10} {:14} {}",
                    t.id,
                    t.version,
                    json!(t.status).as_str().unwrap(),
                    t.board,
                    t.agent
                ));
            }
            if tasks.is_empty() {
                rows.push("No tasks yet. Use factory enqueue or factory run.".into());
            }
            return Ok((json!(tasks), rows.join("\n")));
        }
        _ => unreachable!(),
    };
    let value = app.execute(action)?;
    let plain = if let Some(id) = value["id"].as_str() {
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
