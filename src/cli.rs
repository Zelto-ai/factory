use clap::{Parser, Subcommand};
use factory::{
    model::{Config, render},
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

pub async fn run() -> Result<(), String> {
    let machine = std::env::args_os().any(|a| a == "--json");
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        Err(e) if machine && e.use_stderr() => {
            return Err(json!({"error":e.to_string()}).to_string());
        }
        Err(e) => e.exit(),
    };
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
        _ => unreachable!(),
    }
}
