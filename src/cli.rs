mod comment;
mod image;
mod release;
mod workspace;
use clap::{Parser, Subcommand};
use factory::{
    auth::SecurityRequest,
    model::{Config, Workspace},
    runtime::{Status, Task},
    service::{
        Action, Service, Template,
        update::{self, Launch},
    },
    triggers,
};
use serde_json::{Value, json};
use std::{
    io::{IsTerminal, Write},
    path::PathBuf,
};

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
    /// Check the local Factory service on port 4141 (Linux)
    #[cfg(target_os = "linux")]
    Watchdog {
        /// Check the local HTTP endpoint once without requesting recovery
        #[arg(long)]
        once: bool,
    },
    /// Install the standard Linux systemd service from a trusted release (requires root)
    #[cfg(target_os = "linux")]
    InstallService {
        /// Enable systemd supervision using local HTTP health checks (restarts the service)
        #[arg(long)]
        watchdog: bool,
        /// Print the service definitions without making changes
        #[arg(long)]
        dry_run: bool,
    },
    /// Show or change your profile picture (requires FACTORY_EMAIL and FACTORY_PASSWORD)
    Profile {
        /// Static PNG up to 96 KiB and 256 × 256 pixels
        #[arg(long, value_name = "FILE", conflicts_with = "remove")]
        image: Option<PathBuf>,
        /// Remove your current profile picture
        #[arg(long)]
        remove: bool,
    },
    /// Manage your passkeys and authenticator app (requires FACTORY_EMAIL and FACTORY_PASSWORD)
    Security {
        #[command(subcommand)]
        request: Option<SecurityRequest>,
    },
    /// Show or set the public HTTPS address where passkeys also work
    PasskeyAddress {
        /// Address people open, such as https://factory.example.com
        #[arg(conflicts_with = "remove")]
        address: Option<String>,
        /// Accept passkeys only on localhost again
        #[arg(long)]
        remove: bool,
    },
    /// Preview workspace edits, apply with --revision, or list the JSON schema with no edits
    /// Use save_factory_template, create_from_template or update_factory_template for reusable factories.
    Design {
        /// JSON object or ordered array. Use - to read stdin. Set reasoningEffort with configure_agent (default clears it)
        edits: Option<String>,
        /// Commit the exact edits from this preview
        #[arg(long, requires = "edits")]
        revision: Option<String>,
    },
    /// Remove one agent and its triggers. Keep workspace channels and task history
    RemoveAgent {
        /// Factory ID from factory plan
        factory: String,
        /// Agent ID in that factory
        agent: String,
        /// Also detach linked channels that no other agent on this canvas uses
        #[arg(long)]
        detach_boards: bool,
    },
    /// Review local model grants on this host
    AgentGrants,
    /// Authorize future tasks for the reviewed local agent
    GrantAgent {
        agent: String,
        #[arg(long)]
        fingerprint: String,
        #[arg(long)]
        confirm: bool,
    },
    /// Revoke local model access for future tasks
    RevokeAgent { agent: String },
    /// Manage a workspace agent connection. Pi uses local Ollama or OpenRouter with --api-key-stdin
    AgentConnection {
        #[arg(value_enum)]
        provider: factory::service::agent_connection::Provider,
        /// Read an OpenRouter API key from stdin for pi connect. Never pass a key in arguments.
        #[arg(long)]
        api_key_stdin: bool,
        #[arg(value_enum, default_value = "status")]
        operation: factory::service::ConnectionOperation,
    },
    /// Manage this workspace's T3 Connect MCP connections and inspect available settings
    T3 {
        #[arg(value_enum, default_value = "status")]
        operation: factory::service::t3::Operation,
        /// Workspace connection name. Connect and disconnect use "default" if omitted.
        /// Refresh without a name updates all connections. Status lists every connection.
        #[arg(long, value_name = "NAME")]
        connection: Option<String>,
        /// MCP endpoint copied from T3 Connect. Repeat connect with the same name and URL to restart approval.
        #[arg(long, value_name = "MCP_URL")]
        url: Option<String>,
    },
    /// Plan and review factory changes with your local chat client
    Chat {
        #[command(subcommand)]
        request: factory::service::chat::Request,
    },
    /// Manage channel review and connect Slack, Linear, GitHub or Jira via Vercel Board
    Board {
        #[command(subcommand)]
        command: BoardCommand,
    },
    /// Pin comments to canvas coordinates, boards, agents or annotations
    #[command(alias = "comments")]
    Comment {
        #[command(subcommand)]
        command: comment::Comment,
    },
    /// Manage inline images in a factory's canvas layout
    Image {
        #[command(subcommand)]
        command: image::Image,
    },
    /// Open the original factory.json pipeline editor
    Legacy,
    /// Manage remote MCP keys or generate a private Grok Bot setup
    McpAccess {
        #[command(subcommand)]
        request: factory::auth::McpAccess,
    },
    /// Serve Factory tools over MCP stdio (use serve separately for background workers)
    Mcp {
        /// Expose read-only tools, including channels, reviews and diagnostics
        #[arg(long)]
        read_only: bool,
    },
    /// Private startup protocol between Factory.app and its bundled engine.
    #[command(hide = true)]
    Desktop,
    /// Serve the local API, signed hooks, schedules and workers
    Serve {
        /// Override the port in ~/.config/factory/port (default 4141)
        #[arg(long)]
        port: Option<u16>,
        #[arg(long,default_value_t=2,value_parser=clap::value_parser!(u8).range(1..=32))]
        workers: u8,
        /// Disable account checks for a trusted, single-user local instance
        #[arg(long)]
        local_no_auth: bool,
    },
    /// Update Factory to the latest signed release, or manage automatic updates
    Update {
        #[command(subcommand)]
        request: Option<update::Request>,
    },
    /// Choose how soon task changes reach the disk. Use raspberry on a slow SD card
    Storage {
        #[command(subcommand)]
        request: Option<factory::service::storage::Request>,
    },
    /// Check that this executable can open a project. Used before an update.
    #[command(hide = true)]
    Preflight,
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
        #[command(flatten)]
        replacement: Replacement,
    },
    /// Queue a task for one specific agent
    Run {
        agent: String,
        input: String,
        #[arg(long)]
        key: Option<String>,
        #[command(flatten)]
        replacement: Replacement,
    },
    /// Process queued tasks without the scheduler. Use -w to limit the workspace
    Work {
        #[arg(long, default_value_t = 100)]
        limit: usize,
    },
    /// List task previews or inspect one task. Add --json for full history and snapshot
    #[command(alias = "status")]
    Tasks { task: Option<String> },
    /// Browse local channel conversations without marking them read
    Messages {
        /// Workspace board ID
        board: String,
        /// Show a root message and its replies
        #[arg(long)]
        thread: Option<i64>,
        /// Load the page before this message cursor
        #[arg(long)]
        before: Option<i64>,
        /// Messages per page (1–100, default 50)
        #[arg(long, value_parser = clap::value_parser!(u16).range(1..=100))]
        limit: Option<u16>,
        /// Search message text
        #[arg(long)]
        search: Option<String>,
        /// Only pinned messages
        #[arg(long)]
        pinned: bool,
        /// Only conversations you follow
        #[arg(long)]
        following: bool,
        /// Filter by a label
        #[arg(long)]
        label: Option<String>,
    },
    /// Post, reply or manage messages on a local workspace channel
    Discussion {
        #[command(subcommand)]
        request: factory::service::discussion::Request,
    },
    /// Read and update workspace metrics used by canvas widgets and {{metrics.id}} in agent instructions
    Metrics {
        #[command(subcommand)]
        request: Option<factory::service::metrics::MetricRequest>,
    },
    /// Show available work, your assignments and work picked by others
    Channels,
    /// Take an available review or legacy answer at the displayed revision
    Pick(Assignment),
    /// Return an assigned review or legacy answer to the available queue
    Release(Assignment),
    /// Assign a pending review or legacy answer to a workspace member
    Assign {
        #[command(flatten)]
        revision: Assignment,
        /// Member ID shown by factory channels
        #[arg(long)]
        user: String,
    },
    /// List pending reviews and legacy answers on subscribed boards
    Reviews {
        /// Workspace member ID (defaults to the installation owner)
        #[arg(long)]
        user: Option<String>,
    },
    /// Add a board to a member's review inbox
    Subscribe {
        board: String,
        /// Workspace member ID (defaults to the installation owner)
        #[arg(long)]
        user: Option<String>,
    },
    /// Remove a board from a member's review inbox without changing tasks
    Unsubscribe {
        board: String,
        /// Workspace member ID (defaults to the installation owner)
        #[arg(long)]
        user: Option<String>,
    },
    /// Release a reviewed result, optionally editing it
    Approve(Review),
    /// End the task without publishing successors
    Reject(Review),
    /// Return a draft to its agent with feedback
    Changes(Review),
    /// Finish an answer left pending by a pre-upgrade worker
    Answer(Review),
    /// Requeue a failed task
    Retry(Review),
    /// Clear a failed task from active work while retaining its history
    Acknowledge(Review),
    /// Start a revision of a completed run with the original agent and your feedback
    SendBack(Review),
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
    /// Install Codex or Claude Code for this OS user if missing, without signing in
    InstallCli {
        #[arg(value_enum)]
        client: factory::service::cli_install::Cli,
    },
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
struct Replacement {
    /// Acknowledge this failed task when its replacement is queued at the same destination
    #[arg(long, value_name = "TASK", requires = "version")]
    replace: Option<String>,
    /// Current version of the failed task shown by factory tasks
    #[arg(long, requires = "replace")]
    version: Option<u64>,
}

impl Replacement {
    fn source(&self) -> Option<factory::service::TaskSource> {
        Some(factory::service::TaskSource {
            id: self.replace.clone()?,
            version: self.version?,
        })
    }
}

#[derive(clap::Args)]
struct Assignment {
    /// Task ID shown by factory channels
    task: String,
    /// Current task version. Stale assignments are rejected.
    #[arg(long)]
    version: u64,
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

use factory::service::{board_sync, listener};
#[derive(Subcommand)]
enum BoardCommand {
    /// Require human review on future arrivals, or allow automatic pickup
    Review {
        board: String,
        #[arg(value_parser=["on","off"])]
        mode: String,
    },
    #[command(flatten)]
    Managed(board_sync::Request),
    /// Control a listener owned by the running server for this project
    Listener {
        #[command(subcommand)]
        operation: ListenerCommand,
    },
    /// Run the local listener for one remote Board channel until stopped
    Run(board_sync::BridgeArgs),
}

#[derive(Subcommand)]
enum ListenerCommand {
    /// Check the local process without contacting Vercel
    Status {
        #[arg(long)]
        board: String,
    },
    /// Start the listener on this host. May claim real tasks and publish output.
    Start {
        /// Factory input board ID
        #[arg(long)]
        board: String,
        /// Vercel team slug or ID
        #[arg(long)]
        scope: String,
        /// Existing remote Vercel Board name
        #[arg(long)]
        remote: String,
        /// Exact source channel on the remote Board
        #[arg(long)]
        channel: String,
        /// Also promote new matching synced threads by exact message.from key
        #[arg(long)]
        sync_source: Option<String>,
        /// Map terminal output with local-board=remote-channel. Repeatable.
        #[arg(long)]
        publish: Vec<String>,
    },
    /// Stop this host's listener. Vercel's managed sync continues.
    Stop {
        #[arg(long)]
        board: String,
    },
}

impl ListenerCommand {
    fn request(&self, workspace: String) -> listener::Request {
        match self {
            Self::Status { board } => listener::Request::Status {
                workspace,
                board: board.clone(),
            },
            Self::Stop { board } => listener::Request::Stop {
                workspace,
                board: board.clone(),
            },
            Self::Start {
                board,
                scope,
                remote,
                channel,
                sync_source,
                publish,
            } => listener::Request::Start(listener::Route {
                workspace,
                board: board.clone(),
                scope: scope.clone(),
                remote: remote.clone(),
                channel: channel.clone(),
                sync_source: sync_source.clone(),
                publish: publish.clone(),
            }),
        }
    }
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
    if matches!(cli.command, Command::Desktop) {
        return crate::server::desktop(&cli.config)
            .await
            .inspect_err(|error| {
                println!("{}", json!({"error":error}));
            });
    }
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

fn security_text(value: &Value) -> Result<String, String> {
    if let Some(uri) = value["uri"].as_str() {
        let mut lines = vec!["Scan this code with your authenticator app:".to_owned()];
        let colors = std::io::stdout().is_terminal();
        for line in factory::auth::terminal_qr(uri)?.lines() {
            lines.push(if colors {
                format!("\x1b[97;40m{line}\x1b[0m")
            } else {
                line.into()
            });
        }
        lines.push(format!(
            "Or enter this key: {}",
            value["secret"].as_str().unwrap_or_default()
        ));
        lines.push("Then run factory security confirm-authenticator CODE to turn it on.".into());
        return Ok(lines.join("\n"));
    }
    let day = |value: &Value| {
        value
            .as_i64()
            .and_then(|at| chrono::DateTime::from_timestamp(at, 0))
            .map(|at| at.format("%Y-%m-%d").to_string())
    };
    let mut lines = vec![];
    for passkey in value["passkeys"].as_array().into_iter().flatten() {
        lines.push(format!(
            "{} · added {} · {}\n  {}",
            passkey["name"].as_str().unwrap_or_default(),
            day(&passkey["created"]).unwrap_or_default(),
            day(&passkey["lastUsed"]).map_or("never used".into(), |at| format!("last used {at}")),
            passkey["id"].as_str().unwrap_or_default(),
        ));
    }
    if lines.is_empty() {
        lines.push("No passkeys. Run factory security add-passkey to create one.".into());
    }
    lines.push(if value["authenticator"]["enabled"] == true {
        format!(
            "Authenticator app on · {} recovery codes left",
            value["authenticator"]["recoveryCodesRemaining"]
        )
    } else {
        "Authenticator app off. Run factory security start-authenticator to set it up.".into()
    });
    if let Some(codes) = value["recoveryCodes"].as_array() {
        lines.push(
            "Save these recovery codes now. Each works once and they won't be shown again:".into(),
        );
        lines.extend(
            codes
                .iter()
                .filter_map(Value::as_str)
                .map(|code| format!("  {code}")),
        );
    }
    Ok(lines.join("\n"))
}

type Output = Result<(Value, String), String>;
async fn execute(cli: &Cli) -> Output {
    match &cli.command {
        #[cfg(target_os = "linux")]
        Command::Watchdog { once } => {
            if !once {
                return Err(
                    "Use factory watchdog --once to check HTTP or install-service --watchdog for systemd supervision.".into(),
                );
            }
            if !crate::watchdog::check().await {
                return Err("Factory did not respond successfully on 127.0.0.1:4141.".into());
            }
            return Ok((
                json!({"responsive":true}),
                "Factory responded on 127.0.0.1:4141.".into(),
            ));
        }
        #[cfg(target_os = "linux")]
        Command::InstallService { watchdog, dry_run } => {
            return crate::watchdog::install(*watchdog, *dry_run);
        }
        Command::Security { request } => {
            let request = request.clone().unwrap_or_default();
            // Only a browser can create a passkey. Point to it instead of
            // printing a challenge that would expire unused.
            let open = matches!(request, SecurityRequest::PasskeyOptions { .. });
            let value = Service::execute_at(
                &cli.config,
                Action::Security {
                    request: if open {
                        SecurityRequest::Status
                    } else {
                        request
                    },
                    password: None,
                    expected_account: None,
                },
            )?;
            let text = if open {
                let url = value["url"]
                    .as_str()
                    .ok_or("Start factory serve to use passkeys.")?;
                format!("Open {url} on this machine, sign in and choose Add a passkey.")
            } else {
                security_text(&value)?
            };
            return Ok((value, text));
        }
        Command::PasskeyAddress { address, remove } => {
            let auth = Service::open(&cli.config)?.auth()?;
            if *remove {
                auth.remove_passkey_address()?;
            } else if let Some(address) = address {
                auth.set_passkey_address(address)?;
            }
            let address = auth.passkey_address()?;
            let text = match &address {
                Some(origin) => format!("Passkeys work at {origin} and on localhost."),
                None => "Passkeys work only on localhost.".into(),
            };
            return Ok((json!({"address":address}), text));
        }
        Command::Profile { image, remove } => {
            use base64::{Engine, engine::general_purpose::STANDARD};
            use std::io::Read;
            let picture = if let Some(path) = image {
                let mut bytes = vec![];
                std::fs::File::open(path)
                    .map_err(|e| format!("Cannot open profile picture: {e}"))?
                    .take(factory::model::logo::MAX_PNG_BYTES as u64 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|e| format!("Cannot read profile picture: {e}"))?;
                Some(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
            } else {
                remove.then(String::new)
            };
            let value = Service::execute_at(
                &cli.config,
                Action::Profile {
                    picture,
                    expected_account: None,
                },
            )?;
            let status = if *remove {
                "picture removed"
            } else if image.is_some() {
                "picture saved"
            } else if value["picture"].is_string() {
                "picture set"
            } else {
                "using initials"
            };
            let plain = format!(
                "{} · {status}",
                display_text(value["name"].as_str().unwrap_or_default())
            );
            return Ok((value, plain));
        }
        Command::Serve {
            port,
            workers,
            local_no_auth,
        } => {
            let port = match port {
                Some(port) => *port,
                None => crate::local_port().map_err(|e| e.to_string())?,
            };
            let launch = Launch {
                port,
                workers: *workers,
                local_no_auth: *local_no_auth,
            };
            let listener = crate::server::bind(port).await?;
            let served = async {
                update::begin(&cli.config)?;
                let service = Service::open(&cli.config)?;
                crate::server::serve(service, listener, *workers, *local_no_auth, false).await
            }
            .await;
            served.map_err(|error| update::recover(&cli.config, launch, error))?;
            return Ok((json!({"stopped":true}), "Stopped.".into()));
        }
        Command::Update { request } => {
            let request = request.clone().unwrap_or(update::Request::Install {});
            return self::release::execute(&cli.config, request);
        }
        Command::Storage { request } => {
            use factory::service::storage::Request;
            let request = request.clone().unwrap_or(Request::Status {});
            let value = Service::execute_at(&cli.config, Action::Storage { request })?;
            let text = if value["mode"] == "raspberry" {
                "Storage mode raspberry. Task changes are confirmed on disk about once a minute, so a power cut can lose the last minute. A task is still confirmed before it starts."
            } else {
                "Storage mode standard. Every task change is confirmed on disk at once."
            };
            return Ok((value, text.into()));
        }
        Command::Preflight => {
            return Ok((Service::open(&cli.config)?.preflight()?, "Ready.".into()));
        }
        Command::InstallCli { client } => {
            let report = client.install()?;
            let status = if report["installed"] == true {
                "Installed"
            } else {
                "Already installed"
            };
            let path = display_text(report["path"].as_str().unwrap_or_default());
            let args = match client {
                factory::service::cli_install::Cli::Codex => "login",
                factory::service::cli_install::Cli::Claude => "auth login",
            };
            let login = format!("'{}' {args}", path.replace('\'', "'\\''"));
            let remote = if matches!(client, factory::service::cli_install::Cli::Codex) {
                format!(" Without a browser on this host, run {login} --device-auth.")
            } else {
                String::new()
            };
            return Ok((
                report,
                format!("{status} at {path}. To sign in, run {login}.{remote}"),
            ));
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
            let value = Service::execute_at(
                &cli.config,
                Action::BoardSync {
                    request: Box::new(request.clone()),
                },
            )?;
            let summary = match value["running"].as_bool() {
                Some(true) => {
                    let url = display_text(value["url"].as_str().unwrap_or_default());
                    let mut text = format!("Board inspector · {url}");
                    if let Some(expiry) = value["expiresAt"]
                        .as_i64()
                        .and_then(|t| chrono::DateTime::from_timestamp(t, 0))
                    {
                        text.push_str(&format!(
                            "\nExpires {} UTC",
                            expiry.format("%Y-%m-%d %H:%M")
                        ));
                    }
                    text.push_str(
                        "\nKeep this URL private. Close with factory board inspector-stop.",
                    );
                    text
                }
                Some(false) => "Board inspector is stopped.".to_owned(),
                None => String::new(),
            };
            return Ok((value, summary));
        }
        Command::Board {
            command: BoardCommand::Listener { operation },
        } => {
            // Explicit IDs let the operator stop a route even after removing
            // the workspace from the definition.
            let workspace = match cli.workspace.clone() {
                Some(id) => id,
                None => {
                    let cfg = Config::load(&cli.config)?;
                    if cfg.workspaces.len() != 1 {
                        return Err("Select a workspace with -w <id>. See factory plan.".into());
                    }
                    cfg.workspaces[0].id.clone()
                }
            };
            let value = Service::execute_at(
                &cli.config,
                Action::Listener {
                    request: Box::new(operation.request(workspace)),
                },
            )?;
            let text = format!(
                "{}/{} · {}\n{}",
                value["workspace"].as_str().unwrap_or_default(),
                value["board"].as_str().unwrap_or_default(),
                value["state"].as_str().unwrap_or_default(),
                value["message"].as_str().unwrap_or_default()
            );
            return Ok((value, text));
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
                    if board.review {
                        lines.push(format!("  #{} · human review on arrival", board.id));
                    }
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
                        let active = if a.enabled { "" } else { " [off]" };
                        lines.push(format!(
                            "    {} → {} ({}){active} → {}",
                            if a.watches.is_empty() {
                                "on demand".to_string()
                            } else {
                                a.watches.join(", ")
                            },
                            a.id,
                            a.provider,
                            if a.agent_routing {
                                format!("agent chooses from [{}]", a.outputs.join(", "))
                            } else if a.outputs.is_empty() {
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
            let output =
                factory::service::metric_prompt::simulate(&cli.config, &workspace.id, a, input)?;
            Ok((
                json!({"output":output,"review_outputs":workspace.boards.iter().filter(|b|b.review && a.outputs.contains(&b.id)).map(|b|&b.id).collect::<Vec<_>>(),"outputs":a.outputs}),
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
            if let Command::Board {
                command: BoardCommand::Review { board, mode },
            } = &cli.command
            {
                let mut updated = config.clone();
                let target = updated
                    .workspaces
                    .iter_mut()
                    .find(|w| w.id == ws.id)
                    .and_then(|w| w.boards.iter_mut().find(|b| b.id == *board))
                    .ok_or("Unknown channel in this workspace. See factory plan.")?;
                target.review = mode == "on";
                if ws.board(board)?.review != target.review {
                    Service::execute_at(
                        &cli.config,
                        Action::Save {
                            base: config.clone(),
                            config: updated,
                        },
                    )?;
                }
                return Ok((
                    json!({"workspace":ws.id,"board":board,"review":mode=="on"}),
                    format!("#{} · review {} for new arrivals", board, mode),
                ));
            }
            if let Command::McpAccess { request } = &cli.command {
                let report = Service::execute_at(
                    &cli.config,
                    Action::McpAccess {
                        workspace: ws.id.clone(),
                        request: request.clone(),
                    },
                )?;
                return Ok((report, String::new()));
            }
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
            if let Command::AgentConnection {
                api_key_stdin,
                provider,
                operation,
            } = &cli.command
            {
                let value = Service::execute_at(
                    &cli.config,
                    Action::AgentConnection {
                        api_key: if *api_key_stdin {
                            let mut key = String::new();
                            std::io::stdin()
                                .read_line(&mut key)
                                .map_err(|_| "Cannot read Pi key.")?;
                            Some(factory::service::agent_connection::PiKey(
                                key.trim().to_owned(),
                            ))
                        } else {
                            None
                        },
                        workspace: ws.id.clone(),
                        provider: *provider,
                        operation: *operation,
                    },
                )?;
                let state = if value["connected"] == false {
                    "disconnected"
                } else if value["available"] == true {
                    "connected"
                } else {
                    "unavailable"
                };
                let mut text = format!(
                    "{} · {state}\n{}",
                    value["name"].as_str().unwrap_or_default(),
                    value["detail"].as_str().unwrap_or_default()
                );
                for model in value["models"].as_array().into_iter().flatten() {
                    text.push_str(&format!("\n  {}", model.as_str().unwrap_or_default()));
                }
                return Ok((value, text));
            }
            if let Command::T3 {
                operation,
                url,
                connection,
            } = &cli.command
            {
                if matches!(operation, factory::service::t3::Operation::Status)
                    && connection.is_some()
                {
                    return Err(
                        "Status lists all T3 connections. Omit --connection when checking status."
                            .into(),
                    );
                }
                if matches!(operation, factory::service::t3::Operation::Connect) {
                    if url.as_deref().is_none_or(|s| s.trim().is_empty()) {
                        return Err("Pass --url with the MCP endpoint from T3 Connect.".into());
                    }
                } else if url.is_some() {
                    return Err("Use --url only with factory t3 connect.".into());
                }
                let value = Service::execute_at(
                    &cli.config,
                    Action::T3 {
                        workspace: ws.id.clone(),
                        operation: *operation,
                        connection: connection.clone(),
                        url: url.clone(),
                    },
                )?;
                let text = t3_summary(&prefix(cli, &ws.id), &value);
                return Ok((value, text));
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
                if let factory::service::chat::Request::Preview { thread, turn } = request
                    && let Some(revision) = value["revision"].as_str()
                {
                    let preview = if let Some(command) = value["command"].as_str() {
                        display_text(command)
                    } else {
                        serde_json::to_string_pretty(&value["preview"])
                            .map_err(|e| e.to_string())?
                    };
                    summary = format!(
                        "{preview}\nTo approve, run factory chat apply -w {} {thread} {turn} --revision {revision}",
                        ws.id
                    );
                }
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
                                "To review, run factory chat preview -w {} {thread} {id}\n",
                                ws.id
                            ));
                        }
                    }
                }
                return Ok((value, summary));
            }
            if let Command::Comment { command } = &cli.command {
                return comment::execute(cli, &config, ws, command);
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
        Design { edits, revision } => {
            let edits = match edits.as_deref() {
                None => vec![],
                Some(raw) => {
                    let value: serde_json::Value = if raw == "-" {
                        serde_json::from_reader(std::io::stdin())
                    } else {
                        serde_json::from_str(raw)
                    }
                    .map_err(|e| format!("Expected an edit or array of edits in JSON. {e}"))?;
                    match value {
                        serde_json::Value::Array(v) => v,
                        other => vec![other],
                    }
                }
            };
            Action::Design {
                workspace,
                edits,
                revision: revision.clone(),
            }
        }
        RemoveAgent {
            factory,
            agent,
            detach_boards,
        } => Action::RemoveAgent {
            workspace,
            factory: factory.clone(),
            agent: agent.clone(),
            detach_boards: *detach_boards,
        },
        Enqueue {
            board,
            input,
            key,
            replacement,
        } => Action::Enqueue {
            workspace,
            board: board.clone(),
            input: input.clone(),
            key: key.clone(),
            source: replacement.source(),
        },
        Run {
            agent,
            input,
            key,
            replacement,
        } => Action::Run {
            workspace,
            agent: agent.clone(),
            input: input.clone(),
            key: key.clone(),
            source: replacement.source(),
        },
        Messages {
            board,
            thread,
            before,
            limit,
            search,
            pinned,
            following,
            label,
        } => Action::Messages {
            workspace,
            board: board.clone(),
            thread: *thread,
            before: *before,
            limit: *limit,
            search: search.clone(),
            pinned: pinned.then_some(true),
            following: following.then_some(true),
            label: label.clone(),
        },
        Discussion { request } => Action::Discussion {
            workspace,
            request: Box::new(request.clone()),
        },
        Metrics { request } => Action::Metrics {
            workspace,
            request: request
                .clone()
                .unwrap_or(factory::service::metrics::MetricRequest::List),
        },
        Channels => Action::Channels { workspace },
        Pick(r) => Action::Pick {
            workspace,
            task: r.task.clone(),
            version: r.version,
        },
        Release(r) => Action::Release {
            workspace,
            task: r.task.clone(),
            version: r.version,
        },
        Assign { revision: r, user } => Action::Assign {
            workspace,
            task: r.task.clone(),
            version: r.version,
            user: user.clone(),
        },
        Reviews { user } => Action::Reviews {
            workspace,
            user: user.clone(),
        },
        Subscribe { board, user } => Action::Subscribe {
            workspace,
            board: board.clone(),
            user: user.clone(),
        },
        Unsubscribe { board, user } => Action::Unsubscribe {
            workspace,
            board: board.clone(),
            user: user.clone(),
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
        Acknowledge(d) => Action::Acknowledge(decision(d)),
        SendBack(d) => Action::SendBack(decision(d)),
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
    let plain = if cli.json {
        String::new()
    } else if let Design { .. } = &cli.command {
        if value.get("schema").is_some() {
            serde_json::to_string_pretty(&value).unwrap()
        } else {
            let mut lines = value["changes"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|s| s.as_str().map(display_text))
                .collect::<Vec<_>>();
            if let Some(token) = value["revision"].as_str() {
                lines.push(format!(
                    "Preview only. Repeat with --revision {token} to apply."
                ));
            } else {
                lines.push("Applied.".into());
            }
            lines.join("\n")
        }
    } else if let RemoveAgent { factory, agent, .. } = &cli.command {
        let detached: Vec<String> =
            serde_json::from_value(value["detached"].clone()).map_err(|e| e.to_string())?;
        let mut message =
            format!("Removed {agent} from {factory}. Workspace channels and task history kept.");
        if !detached.is_empty() {
            message.push_str(&format!(
                " Detached from this canvas: {}.",
                detached.join(", ")
            ));
        }
        message
    } else if matches!(cli.command, Messages { .. } | Discussion { .. }) {
        discussion_summary(&value)
    } else if let Metrics { request } = &cli.command {
        use factory::service::metrics::MetricRequest::*;
        let selected = match request {
            None | Some(List) => None,
            Some(Record { id, .. } | Increment { id, .. }) => Some(id.as_str()),
        };
        let mut rows = vec![format!("Metrics · {}", ws.id)];
        for item in value["metrics"].as_array().into_iter().flatten() {
            let Some(id) = item["id"].as_str() else {
                continue;
            };
            if selected.is_none_or(|filter| filter == id) {
                rows.push(format!(
                    "  {id}  {}  {{{{metrics.{id}}}}}",
                    item["value"].as_f64().unwrap_or_default()
                ));
            }
        }
        if rows.len() == 1 {
            rows.push(format!(
                "No metrics yet. Try factory -w {} metrics record organic-clicks 102 --key analytics-week-1",
                ws.id
            ));
        }
        rows.join("\n")
    } else if matches!(cli.command, Channels) {
        channel_summary(cli, ws, &value)?
    } else if matches!(cli.command, Pick(_) | Release(_) | Assign { .. }) {
        let state = if let Some(user) = value["assignee"].as_str().filter(|id| !id.is_empty()) {
            format!("Assigned to {}", display_text(user))
        } else {
            "Available".to_owned()
        };
        format!(
            "{state} · #{} · {} · v{}",
            value["board"].as_str().unwrap_or_default(),
            value["id"].as_str().unwrap_or_default(),
            value["version"]
        )
    } else if value["reviews"].is_array() {
        let channels: Vec<String> =
            serde_json::from_value(value["subscriptions"].clone()).map_err(|e| e.to_string())?;
        let mut tasks: Vec<Task> =
            serde_json::from_value(value["reviews"].clone()).map_err(|e| e.to_string())?;
        let answers: Vec<Task> =
            serde_json::from_value(value["answers"].clone()).map_err(|e| e.to_string())?;
        let user = value["user"].as_str().unwrap_or_default();
        let mut lines = vec![format!(
            "{} · {user} · {} reviews · {} legacy answers",
            ws.id,
            tasks.len(),
            answers.len()
        )];
        if channels.is_empty() {
            lines.push(format!(
                "No subscriptions. Add a board with {} subscribe <board> --user {user}.",
                prefix(cli, &ws.id)
            ));
        } else {
            lines.push(format!("Following #{}", channels.join(", #")));
        }
        tasks.extend(answers);
        if !tasks.is_empty() {
            lines.push(list(cli, ws, &tasks));
        }
        lines.join("\n")
    } else if let Some(subscribed) = value["subscribed"].as_bool() {
        let board = value["board"].as_str().unwrap_or_default();
        let user = value["user"].as_str().unwrap_or_default();
        let state = if subscribed {
            "Subscribed"
        } else {
            "Unsubscribed"
        };
        format!("{state} · {} / #{board} · {user}", ws.id)
    } else if let Some(token) = value["token"].as_str() {
        format!("Share this single-use invitation token privately.\n{token}")
    } else if value["ok"] == true {
        "Workspace access updated.".to_owned()
    } else if value["members"].is_array() {
        let mut roster = workspace::members(&ws.id, &value);
        if let Some(rows) = value["subscriptions"]
            .as_array()
            .filter(|rows| !rows.is_empty())
        {
            roster.push_str("\n\nReview subscriptions");
            for row in rows {
                let board = row["board"].as_str().unwrap_or_default();
                let user = row["user"].as_str().unwrap_or_default();
                roster.push_str(&format!("\n#{board}  {user}"));
            }
        }
        roster
    } else if let Some(id) = value["id"].as_str() {
        format!(
            "{id}  v{}  {}",
            value["version"],
            if value["acknowledged"] == true {
                "failed (acknowledged)"
            } else {
                value["status"].as_str().unwrap()
            }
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

fn t3_summary(command: &str, value: &Value) -> String {
    use std::fmt::Write;
    let clean = |item: &Value| display_text(item.as_str().unwrap_or("")).replace('\n', " ");
    let connections = value["connections"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let mut summary = String::new();
    if value["authorizationUrl"].is_string() {
        let _ = write!(
            summary,
            "T3 · authorization pending\nOpen {}\nAfter approval, run {command} t3 status\n",
            clean(&value["authorizationUrl"])
        );
    }
    if connections.is_empty() && summary.is_empty() {
        let _ = write!(
            summary,
            "T3 · disconnected\nConnect with {command} t3 connect --url <MCP_URL>"
        );
    }
    if value["error"].is_string() && !connections.iter().any(|c| c["error"] == value["error"]) {
        let _ = write!(summary, "\n{}", clean(&value["error"]));
    }
    for connection in connections {
        if !summary.is_empty() && !summary.ends_with('\n') {
            summary.push_str("\n\n");
        }
        let state = if connection["pending"] == true {
            "authorization pending"
        } else if connection["connected"] == true {
            "connected"
        } else {
            "disconnected"
        };
        let _ = write!(summary, "T3 · {} · {state}", clean(&connection["name"]));
        if connection["url"].is_string() {
            let _ = write!(summary, " · {}", clean(&connection["url"]));
        }
        if connection["error"].is_string() {
            let _ = write!(summary, "\n  {}", clean(&connection["error"]));
        }
        for env in connection["environments"].as_array().into_iter().flatten() {
            let _ = write!(summary, "\n{} ({})", clean(&env["name"]), clean(&env["id"]));
            for project in env["projects"].as_array().into_iter().flatten() {
                let _ = write!(
                    summary,
                    "\n  Project · {} ({}) · {}",
                    clean(&project["name"]),
                    clean(&project["id"]),
                    clean(&project["path"])
                );
            }
            for provider in env["providers"].as_array().into_iter().flatten() {
                let _ = write!(
                    summary,
                    "\n  Provider · {} ({})",
                    clean(&provider["name"]),
                    clean(&provider["id"])
                );
                for model in provider["models"].as_array().into_iter().flatten() {
                    let _ = write!(
                        summary,
                        "\n    {} ({})",
                        clean(&model["name"]),
                        clean(&model["id"])
                    );
                }
            }
        }
    }
    summary
}

#[test]
fn t3_summary_groups_projects_by_connection_and_keeps_pending_links() {
    let state = json!({
        "authorizationUrl": "https://example.org/approve",
        "connections": [
            {"name":"Studio Mac", "connected":true, "environments":[
                {"name":"Local","id":"studio/env", "projects":[{"id":"p","name":"Writer","path":"~/writer"}]}
            ]},
            {"name":"Remote", "pending":true, "connected":false, "environments":[]},
            {"name":"Spare", "connected":false, "error":"Reconnect"}
        ]
    });
    let output = t3_summary("factory -w content", &state);
    assert!(output.contains("Open https://example.org/approve"));
    assert!(output.contains("T3 · Studio Mac · connected"));
    assert!(output.contains("Local (studio/env)"));
    assert!(output.contains("Project · Writer (p)"));
    assert!(output.contains("T3 · Remote · authorization pending"));
    assert!(output.contains("T3 · Spare · disconnected\n  Reconnect"));
}

fn discussion_summary(value: &Value) -> String {
    let workspace = value["workspace"].as_str().unwrap_or_default();
    let board = value["board"].as_str().unwrap_or_default();
    let mut lines = vec![format!("{workspace} · #{board}")];
    if let Some(page) = value["messages"].as_array() {
        if value["root"].is_object() {
            lines.push(message_line(&value["root"]));
        }
        if page.is_empty() {
            lines.push(
                if value["root"].is_object() {
                    "No replies."
                } else {
                    "No messages found."
                }
                .into(),
            );
        }
        lines.extend(page.iter().map(message_line));
        if let Some(before) = value["before"].as_i64() {
            lines.push(format!("For older messages, repeat with --before {before}"));
        }
        if let Some(unread) = value["unread"][board].as_u64().filter(|n| *n > 0) {
            lines.push(format!(
                "{unread} unread · latest message {}",
                value["latest"]
            ));
        }
    } else if value["message"].is_object() {
        lines.push(message_line(&value["message"]));
    } else {
        lines.push(format!("Read through message {}", value["read"]));
    }
    lines.join("\n")
}

fn message_line(message: &Value) -> String {
    let field = |v: &Value| display_text(v.as_str().unwrap_or_default()).replace('\n', " ");
    let mut meta = vec![
        format!("{} · v{}", message["id"], message["version"]),
        field(&message["name"]),
    ];
    if let Some(time) = message["created"]
        .as_i64()
        .and_then(|t| chrono::DateTime::from_timestamp(t, 0))
    {
        meta.push(time.format("%Y-%m-%d %H:%M UTC").to_string());
    }
    if let Some(thread) = message["thread"].as_i64() {
        meta.push(format!("reply to {thread}"));
    }
    if message["task"].is_string() {
        meta.push(format!("task {}", field(&message["task"])));
    }
    if message["deleted"] == true {
        return format!("{}\n  [deleted]", meta.join(" · "));
    }
    for (key, flag) in [("pinned", "pinned"), ("following", "following")] {
        if message[key] == true {
            meta.push(flag.into());
        }
    }
    if message["edited"].is_number() {
        meta.push("edited".into());
    }
    if let Some(labels) = message["labels"].as_array() {
        meta.extend(labels.iter().map(|v| format!("#{}", field(v))));
    }
    if let Some(count) = message["replies"].as_u64().filter(|n| *n > 0) {
        meta.push(format!(
            "{count} {}",
            if count == 1 { "reply" } else { "replies" }
        ));
    }
    if let Some(unread) = message["unread"].as_u64().filter(|n| *n > 0) {
        meta.push(format!("{unread} unread"));
    }
    if let Some(reactions) = message["reactions"].as_array() {
        for reaction in reactions {
            let mine = if reaction["mine"] == true {
                " (you)"
            } else {
                ""
            };
            meta.push(format!(
                "{} {}{mine}",
                field(&reaction["emoji"]),
                reaction["count"]
            ));
        }
    }
    let text = display_text(message["text"].as_str().unwrap_or_default()).replace('\n', "\n  ");
    format!("{}\n  {text}", meta.join(" · "))
}

fn channel_summary(cli: &Cli, ws: &Workspace, value: &Value) -> Result<String, String> {
    let command = prefix(cli, &ws.id);
    let mut lines = vec![format!("Channels · {}", ws.id)];
    let following: Vec<String> =
        serde_json::from_value(value["subscriptions"].clone()).map_err(|e| e.to_string())?;
    if !following.is_empty() {
        lines.push(format!("Following #{}", following.join(", #")));
    }
    for (key, label) in [
        ("available", "Available"),
        ("assigned", "Assigned to you"),
        ("others", "Assigned to others"),
    ] {
        let tasks: Vec<Task> =
            serde_json::from_value(value[key].clone()).map_err(|e| e.to_string())?;
        lines.push(format!("\n{label} ({})", tasks.len()));
        for task in tasks {
            lines.push(task_line(&task, &format!("#{}", task.board)));
        }
    }
    if let Some(members) = value["members"].as_array().filter(|m| !m.is_empty()) {
        lines.push("\nMembers".to_owned());
        for member in members {
            let name = display_text(member["name"].as_str().unwrap_or_default()).replace('\n', " ");
            let id = member["id"].as_str().unwrap_or_default();
            lines.push(format!("  {name} · {id}"));
        }
    }
    lines.push(format!("\n{command} pick <task> --version <n>"));
    lines.push(format!("{command} release <task> --version <n>"));
    lines.push(format!("{command} assign <task> --user <id> --version <n>"));
    Ok(lines.join("\n"))
}

fn task_line(task: &Task, route: &str) -> String {
    let title = display_text(&task.input)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = title.chars();
    let mut preview: String = chars.by_ref().take(64).collect();
    if chars.next().is_some() {
        preview.push('…');
    }
    let assignment = if task.assignee.is_empty() {
        String::new()
    } else {
        format!(" · assigned to {}", display_text(&task.assignee))
    };
    format!(
        "{:<12}  {preview}\n              {} · v{} · {route}{assignment}",
        if task.acknowledged {
            "Acknowledged"
        } else {
            status(task.status)
        },
        task.id,
        task.version
    )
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
        lines.push(task_line(task, &route.join(" → ")));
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
    if !task.replaces.is_empty() {
        lines.push(format!(
            "Replaces {} · {command} tasks {}",
            display_text(&task.replaces),
            display_text(&task.replaces)
        ));
    }
    if let Some(event) = task.history.first() {
        lines.push(display_text(&event.text));
    }
    if !task.board.is_empty() {
        lines.push(format!("Board    #{}", task.board));
    }
    if !task.assignee.is_empty() {
        lines.push(format!("Assigned to {}", display_text(&task.assignee)));
    }
    if task.status == factory::runtime::Status::Completed {
        for (id, link) in &task.metric_links {
            let amount = match task.measurements.get(id) {
                Some(value) if link.operation == "increment" => format!("{value:+}"),
                Some(value) => value.to_string(),
                None => "Not reported".into(),
            };
            lines.push(format!("Metric   {id} · {amount}"));
        }
    }
    for item in task
        .artifacts
        .iter()
        .chain(&task.input_artifacts)
        .chain(task.deliveries.iter().flat_map(|d| &d.artifacts))
    {
        lines.push(format!(
            "Artifact · {}  {}  {}",
            display_text(&item.kind),
            display_text(&item.title),
            display_text(&item.url)
        ));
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
            lines.push(format!(
                "{}  {}",
                if worker.agent_routing {
                    "Available outputs"
                } else {
                    "Outputs"
                },
                worker.outputs.join(", ")
            ));
        }
        if task.status == Status::Answer {
            lines.push(format!(
                "\nInstructions\n{}",
                display_text(&worker.instructions)
            ));
        }
    }
    let board_review =
        task.status == Status::Review && task.agent.is_empty() && !task.board.is_empty();
    if !board_review {
        lines.push(format!("\nInput\n{}", display_text(&task.input)));
    }
    for (label, text) in [
        ("Requested changes", &task.feedback),
        (
            if board_review {
                "Board review"
            } else if task.status == Status::Review {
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
        Status::Review if board_review => lines.push(format!(
            "\nApproval releases this task on #{} for processing or publishing. Append quoted text to approve an edit.\n{command} approve {revision}\n{command} reject {revision}",
            task.board
        )),
        Status::Review => lines.push(format!(
            "\n{command} approve {revision}\n{command} changes {revision} \"Describe the changes\"\n{command} reject {revision}"
        )),
        Status::Answer => lines.push(format!("\n{command} answer {revision} \"Your answer\"")),
        Status::Failed if task.acknowledged => lines.push("\nAcknowledged. Kept in task history.".into()),
        Status::Failed => {
            let destination = if task.board.is_empty() { format!("run {}", task.agent) } else { format!("enqueue {}", task.board) };
            lines.push(format!("\nCheck for external effects before retrying or replacing this task.\n{command} retry {revision}\n{command} {destination} \"New input\" --replace {revision}\n{command} acknowledge {revision}"));
        }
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
            if task.snapshot.as_ref().is_some_and(|a|a.agent_routing) && task.deliveries.is_empty() {
                lines.push("\nNo tasks sent.".into());
            } else {lines.push("\nHandoffs".into());}
            for child in app.runtime.tasks()?.iter().filter(|t| t.workspace == ws.id && t.parent == task.id) {
                lines.push(format!("#{} · {} · {command} tasks {}",child.board,status(child.status),child.id));
            }
        }
        _ => {}
    }
    if task.status == Status::Completed
        || (task.status == Status::Queued
            && task.agent.is_empty()
            && !task.parent.is_empty()
            && !ws.agents().any(|a| a.watches.contains(&task.board)))
    {
        lines.push(format!(
            "\n{command} send-back {revision} \"Describe the changes\""
        ));
    }
    Ok(lines.join("\n"))
}
