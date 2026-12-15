//! Pinned notes travel with the portable layout. Only edit the selected
//! comment, preserving unknown metadata even on entries we cannot display.
use super::{Action, Cli, Config, Output, Service, Workspace, display_text};
use clap::Subcommand;
use factory::model::Factory;
use rand::{RngCore, rngs::OsRng};
use serde_json::{Value, json};

#[derive(Subcommand)]
pub(super) enum Comment {
    /// List all open and resolved pins on this canvas
    List { factory: String },
    /// Pin a note on the canvas or at an offset from an existing node
    Add {
        factory: String,
        /// Comment text (1–4000 characters)
        text: String,
        /// Stable ID. A unique ID is generated when omitted
        #[arg(long)]
        id: Option<String>,
        /// Optional node key, e.g. board:inbox, agent:writer or annotation:start
        #[arg(long)]
        target: Option<String>,
        /// Horizontal canvas coordinate or offset from the target
        #[arg(long, default_value_t = 0.0, allow_negative_numbers = true)]
        x: f64,
        /// Vertical canvas coordinate or offset from the target
        #[arg(long, default_value_t = 0.0, allow_negative_numbers = true)]
        y: f64,
        /// Display label only, stored with the comment in YAML
        #[arg(long, default_value = "Local operator")]
        author: String,
    },
    /// Reply to an open pin on this canvas
    Reply {
        factory: String,
        id: String,
        text: String,
        /// Stable ID unique within this thread. Generated when omitted
        #[arg(long)]
        reply_id: Option<String>,
        /// Display label only
        #[arg(long, default_value = "Local operator")]
        author: String,
    },
    /// Replace the text on a pin, or on one of its replies
    Edit {
        factory: String,
        id: String,
        text: String,
        /// Edit a reply instead of the opening comment
        #[arg(long)]
        reply_id: Option<String>,
    },
    /// Move a pin. Keep its current anchor unless --target or --detach is supplied
    Move {
        factory: String,
        id: String,
        #[arg(long, allow_negative_numbers = true)]
        x: f64,
        #[arg(long, allow_negative_numbers = true)]
        y: f64,
        /// Set a new anchor and use offsets relative to that node
        #[arg(long, conflicts_with = "detach")]
        target: Option<String>,
        /// Remove the anchor and use absolute canvas coordinates
        #[arg(long)]
        detach: bool,
    },
    /// Mark a pin resolved without removing it
    Resolve { factory: String, id: String },
    /// Restore a resolved pin
    Reopen { factory: String, id: String },
    /// Permanently remove a pin from the definition
    Delete { factory: String, id: String },
}

fn valid_id(id: &str) -> bool {
    (1..=96).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
}

fn point(item: &Value) -> bool {
    item["x"].is_number() && item["y"].is_number()
}

fn valid_text(text: &str) -> bool {
    !text.trim().is_empty() && text.chars().count() <= 4000
}

fn valid_entry(item: &Value) -> bool {
    item["id"].as_str().is_some_and(valid_id)
        && item["text"].as_str().is_some_and(valid_text)
        && item["author"]
            .as_str()
            .is_some_and(|s| s.chars().count() <= 128)
        && item["created"]
            .as_u64()
            .is_some_and(|n| n <= 9_007_199_254_740_991)
}

fn valid(item: &Value) -> bool {
    point(item) && valid_entry(item)
        && item["resolved"].is_boolean()
        && item.get("target").is_none_or(|v| {
            matches!(v.as_str().and_then(|s| s.split_once(':')), Some(("agent" | "board" | "annotation", id)) if !id.is_empty())
        })
}

fn locate(items: &[Value], id: &str, kind: &str) -> Result<usize, String> {
    let mut matches = items.iter().enumerate().filter(|(_, v)| v["id"] == id);
    let (index, item) = matches
        .next()
        .ok_or_else(|| format!("Unknown {kind} ID."))?;
    if matches.next().is_some() || !valid_entry(item) || (kind == "comment" && !valid(item)) {
        return Err(format!(
            "This {kind} ID is ambiguous or malformed. Check the layout."
        ));
    }
    Ok(index)
}

fn entry(
    items: &[Value],
    kind: &str,
    id: Option<&str>,
    text: &str,
    author: &str,
) -> Result<Value, String> {
    let id = id
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{kind}-{:016x}", OsRng.next_u64()));
    if !valid_id(&id) || items.iter().any(|v| v["id"] == id) {
        return Err(format!(
            "Choose an unused {kind} ID with 1–96 lowercase letters, digits, underscores or hyphens."
        ));
    }
    if !valid_text(text) || author.chars().count() > 128 {
        return Err(
            "Use 1–4000 characters of comment text and an author of at most 128 characters.".into(),
        );
    }
    Ok(json!({"id":id, "text":text, "author":author, "created":factory::service::now()}))
}

fn place(
    ws: &Workspace,
    factory: &Factory,
    item: &mut Value,
    x: f64,
    y: f64,
    target: Option<&str>,
) -> Result<(), String> {
    if !x.is_finite() || !y.is_finite() {
        return Err("Use finite numbers for both comment coordinates.".into());
    }
    if let Some(key) = target {
        if !visible(ws, factory, key) {
            return Err("Choose an existing board, agent or annotation on this canvas.".into());
        }
        item["target"] = json!(key);
    }
    item["x"] = json!(x);
    item["y"] = json!(y);
    Ok(())
}

fn visible(ws: &Workspace, factory: &Factory, target: &str) -> bool {
    match target.split_once(':') {
        Some(("agent", id)) => factory.agents.iter().any(|a| a.id == id),
        Some(("board", id)) => {
            ws.boards.iter().any(|b| b.id == id)
                && (point(&factory.layout["positions"][target])
                    || factory
                        .agents
                        .iter()
                        .any(|a| a.watches.iter().chain(&a.outputs).any(|b| b == id)))
        }
        Some(("annotation", id)) => factory.layout["annotations"]
            .as_array()
            .is_some_and(|items| {
                items.iter().any(|a| {
                    a["id"] == id
                        && point(a)
                        && match a["type"].as_str() {
                            Some("text" | "note") => a["text"].is_string(),
                            // Config::load already validates all image annotations.
                            Some("image") => true,
                            Some("pen") => a["points"].as_array().is_some_and(|points| {
                                (1..=10_000).contains(&points.len())
                                    && points.iter().all(|p| {
                                        p.as_array().is_some_and(|xy| {
                                            xy.len() == 2 && xy.iter().all(Value::is_number)
                                        })
                                    })
                            }),
                            _ => false,
                        }
                })
            }),
        _ => false,
    }
}

fn line(item: &Value) -> String {
    let text = |key: &str| display_text(item[key].as_str().unwrap_or_default()).replace('\n', " ");
    let state = if item["resolved"] == true {
        "Resolved"
    } else {
        "Open"
    };
    let target = if item.get("target").is_some() {
        text("target")
    } else {
        "canvas".into()
    };
    let mut output = format!(
        "{} · {state} · {target} ({}, {}) · {}\n  {}",
        text("id"),
        item["x"],
        item["y"],
        text("author"),
        text("text")
    );
    for reply in item["replies"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| valid_entry(r))
    {
        let field =
            |key: &str| display_text(reply[key].as_str().unwrap_or_default()).replace('\n', " ");
        output.push_str(&format!(
            "\n    ↳ {} · {}\n      {}",
            field("id"),
            field("author"),
            field("text")
        ));
    }
    output
}

pub(super) fn execute(cli: &Cli, base: &Config, ws: &Workspace, command: &Comment) -> Output {
    use Comment::*;
    let name = match command {
        List { factory }
        | Add { factory, .. }
        | Reply { factory, .. }
        | Edit { factory, .. }
        | Move { factory, .. }
        | Resolve { factory, .. }
        | Reopen { factory, .. }
        | Delete { factory, .. } => factory,
    };
    let factory = ws
        .factories
        .iter()
        .find(|f| f.id == *name)
        .ok_or("Unknown factory in this workspace.")?;
    if matches!(command, List { .. }) {
        let comments: Vec<_> = factory.layout["comments"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| valid(v))
            .collect();
        let plain = if comments.is_empty() {
            format!("No comments on {name}.")
        } else {
            comments
                .iter()
                .map(|v| line(v))
                .collect::<Vec<_>>()
                .join("\n")
        };
        return Ok((json!(comments), plain));
    }

    let mut config = base.clone();
    let layout = &mut config
        .workspaces
        .iter_mut()
        .find(|w| w.id == ws.id)
        .and_then(|w| w.factories.iter_mut().find(|f| f.id == *name))
        .ok_or("Unknown factory in this workspace.")?
        .layout;
    if layout.is_null() {
        *layout = json!({});
    }
    let comments = layout
        .as_object_mut()
        .ok_or("Expected a layout object.")?
        .entry("comments")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or("Expected a comments array.")?;
    let (action, comment) = match command {
        Add {
            text,
            id,
            target,
            x,
            y,
            author,
            ..
        } => {
            let mut value = entry(comments, "comment", id.as_deref(), text, author)?;
            place(ws, factory, &mut value, *x, *y, target.as_deref())?;
            value["resolved"] = json!(false);
            comments.push(value.clone());
            ("Added", value)
        }
        Reply {
            id,
            text,
            reply_id,
            author,
            ..
        } => {
            let index = locate(comments, id, "comment")?;
            let comment = &mut comments[index];
            if comment["resolved"] == true {
                return Err("Reopen the comment before replying.".into());
            }
            let replies = comment
                .as_object_mut()
                .ok_or("Invalid comment.")?
                .entry("replies")
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .ok_or("Expected a replies array.")?;
            let reply = entry(replies, "reply", reply_id.as_deref(), text, author)?;
            replies.push(reply);
            ("Replied to", comment.clone())
        }
        Edit {
            id, text, reply_id, ..
        } => {
            if !valid_text(text) {
                return Err("Use 1–4000 characters of comment text.".into());
            }
            let index = locate(comments, id, "comment")?;
            let comment = &mut comments[index];
            let action = if let Some(reply_id) = reply_id {
                if comment["resolved"] == true {
                    return Err("Reopen the comment before editing a reply.".into());
                }
                let replies = comment["replies"]
                    .as_array_mut()
                    .ok_or("Unknown reply ID.")?;
                let index = locate(replies, reply_id, "reply")?;
                replies[index]["text"] = json!(text);
                "Edited a reply on"
            } else {
                comment["text"] = json!(text);
                "Edited"
            };
            (action, comment.clone())
        }
        Move {
            id,
            x,
            y,
            target,
            detach,
            ..
        } => {
            let index = locate(comments, id, "comment")?;
            let comment = &mut comments[index];
            place(ws, factory, comment, *x, *y, target.as_deref())?;
            if *detach {
                comment
                    .as_object_mut()
                    .ok_or("Invalid comment.")?
                    .remove("target");
            }
            ("Moved", comment.clone())
        }
        Resolve { id, .. } | Reopen { id, .. } => {
            let i = locate(comments, id, "comment")?;
            let resolved = matches!(command, Resolve { .. });
            comments[i]["resolved"] = json!(resolved);
            (
                if resolved { "Resolved" } else { "Reopened" },
                comments[i].clone(),
            )
        }
        Delete { id, .. } => {
            let i = locate(comments, id, "comment")?;
            ("Deleted", comments.remove(i))
        }
        List { .. } => unreachable!(),
    };
    Service::execute_at(
        &cli.config,
        Action::Save {
            base: base.clone(),
            config,
        },
    )?;
    let plain = format!(
        "{action} comment {} on {name}.",
        comment["id"].as_str().unwrap_or_default()
    );
    Ok((comment, plain))
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;
    use std::{fs, path::Path};
    use tempfile::tempdir;

    fn run(path: &Path, base: &Config, args: &[&str]) -> Output {
        let mut cli = Cli::try_parse_from(
            ["factory", "comment"]
                .into_iter()
                .chain(args.iter().copied()),
        )
        .unwrap();
        cli.config = path.to_owned();
        let super::super::Command::Comment { command } = &cli.command else {
            unreachable!()
        };
        execute(&cli, base, base.workspace("studio")?, command)
    }

    #[test]
    fn pin_lifecycle_keeps_unknown_fields_and_detects_stale_edits() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("factory.yaml");
        let mut initial =
            Config::parse(include_bytes!("../../examples/support/factory.yaml")).unwrap();
        let layout = &mut initial.workspaces[0].factories[0].layout;
        layout["future"] = json!({"a":1});
        layout["comments"] = json!([null,{"id":"reserved","future":true}]);
        fs::write(&path, serde_yaml_ng::to_string(&initial).unwrap()).unwrap();
        for id in ["reserved", "Bad ID"] {
            assert!(run(&path, &initial, &["add", "support", "Question", "--id", id]).is_err());
        }
        for anchor in ["agent:developer", "board:resolved", "annotation:unknown"] {
            assert!(
                run(
                    &path,
                    &initial,
                    &["add", "support", "Question", "--target", anchor]
                )
                .is_err()
            );
        }
        let add = [
            "add",
            "support",
            "Fix this\u{1b}[2J",
            "--target",
            "agent:writer",
            "--id",
            "ask",
            "--x",
            "-1.25",
        ];
        let (created, _) = run(&path, &initial, &add).unwrap();
        assert_eq!(created["x"], -1.25);
        assert!(
            run(&path, &initial, &add)
                .unwrap_err()
                .contains("changed on disk")
        );
        let mut saved = Config::load(&path).unwrap();
        assert!(run(&path, &saved, &add).is_err());
        saved.workspaces[0].factories[0].layout["comments"][2]["future"] = json!(42);
        fs::write(&path, serde_yaml_ng::to_string(&saved).unwrap()).unwrap();
        let (rows, human) = run(&path, &saved, &["list", "support"]).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert!(!human.contains('\u{1b}'));
        for (action, resolved) in [("resolve", true), ("reopen", false), ("delete", false)] {
            let (comment, _) = run(
                &path,
                &Config::load(&path).unwrap(),
                &[action, "support", "ask"],
            )
            .unwrap();
            assert_eq!(comment["resolved"], resolved);
            assert_eq!(comment["future"], 42);
        }
        assert_eq!(json!(Config::load(&path).unwrap()), json!(initial));
    }

    #[test]
    fn replies_text_and_movement_share_one_thread() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("factory.yaml");
        fs::write(&path, include_bytes!("../../examples/support/factory.yaml")).unwrap();
        let apply = |args: &[&str]| run(&path, &Config::load(&path).unwrap(), args);
        let (root, _) = apply(&[
            "add",
            "support",
            "Old",
            "--id",
            "ask",
            "--target",
            "agent:writer",
        ])
        .unwrap();
        apply(&["resolve", "support", "ask"]).unwrap();
        assert!(
            apply(&["reply", "support", "ask", "Later"])
                .unwrap_err()
                .contains("Reopen")
        );
        apply(&["reopen", "support", "ask"]).unwrap();
        let reply = [
            "reply",
            "support",
            "ask",
            "Answer",
            "--reply-id",
            "one",
            "--author",
            "Sam",
        ];
        let (thread, _) = apply(&reply).unwrap();
        assert_eq!(thread["replies"][0]["author"], "Sam");
        assert!(apply(&reply).is_err());
        apply(&["resolve", "support", "ask"]).unwrap();
        assert!(
            apply(&["edit", "support", "ask", "Late", "--reply-id", "one"])
                .unwrap_err()
                .contains("Reopen")
        );
        apply(&["reopen", "support", "ask"]).unwrap();
        assert!(apply(&["edit", "support", "ask", "Wrong", "--reply-id", "missing"]).is_err());
        assert!(apply(&["edit", "support", "ask", "  "]).is_err());
        let (edited, _) = apply(&["edit", "support", "ask", "Updated"]).unwrap();
        assert_eq!(edited["replies"], thread["replies"]);
        assert_eq!(edited["created"], root["created"]);
        assert_eq!(edited["author"], root["author"]);
        let (answer, _) =
            apply(&["edit", "support", "ask", "Revised", "--reply-id", "one"]).unwrap();
        assert_eq!(answer["replies"][0]["text"], "Revised");
        assert_eq!(
            answer["replies"][0]["created"],
            thread["replies"][0]["created"]
        );
        let (moved, _) = apply(&["move", "support", "ask", "--x", "-2.5", "--y", "15"]).unwrap();
        assert_eq!(moved["target"], "agent:writer");
        assert_eq!(moved["x"], -2.5);
        assert!(
            apply(&[
                "move",
                "support",
                "ask",
                "--x",
                "-2.5",
                "--y",
                "15",
                "--target",
                "agent:developer"
            ])
            .is_err()
        );
        let (anchored, _) = apply(&[
            "move",
            "support",
            "ask",
            "--x",
            "4",
            "--y",
            "5",
            "--target",
            "annotation:start",
        ])
        .unwrap();
        assert_eq!(anchored["target"], "annotation:start");
        let (free, _) = apply(&[
            "move", "support", "ask", "--x", "3", "--y", "-8", "--detach",
        ])
        .unwrap();
        assert!(free.get("target").is_none());
        assert_eq!(free["replies"], answer["replies"]);
        assert_eq!(free["text"], "Updated");
        let (listed, plain) = apply(&["list", "support"]).unwrap();
        assert_eq!(listed, json!([free]));
        assert!(plain.contains("Revised") && plain.contains("Sam"));
    }
}
