use super::*;
use rusqlite::Connection;
use std::sync::Barrier;

fn fixture() -> Config {
    Config::parse(
        br#"
version: 1
workspaces:
  - id: one
    name: One
    boards:
      - {id: inbox, name: Inbox}
      - {id: specs, name: Specs}
      - {id: archive, name: Archive}
    factories:
      - id: support
        name: Support
        agents:
          - id: writer
            name: Writer
            instructions: "Spec for {{input}}"
            watches: [inbox]
            outputs: [specs, archive]
      - id: development
        name: Development
        agents:
          - id: developer
            name: Developer
            instructions: "Fix for {{input}}"
            watches: [specs]
  - id: two
    name: Two
    boards:
      - {id: inbox, name: Inbox}
    factories:
      - id: support
        name: Support
        agents:
          - id: writer
            name: Writer
            instructions: "Other {{input}}"
            watches: [inbox]
"#,
    )
    .unwrap()
}

async fn tick(runtime: &Runtime, config: &Config) -> bool {
    runtime.tick(config, &Sessions::new()).await.unwrap()
}

#[tokio::test]
async fn legacy_snapshot_survives_restart_and_only_approved_text_fans_out() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boards.sqlite");
    let mut config = fixture();
    let rt = Runtime::open(&path).unwrap();
    // Seed an old, already-bound row. Modern YAML never produces this snapshot.
    let mut legacy =
        Runtime::direct(&config.workspaces[0], "writer", "CSV missing", "Direct run").unwrap();
    legacy.snapshot.as_mut().unwrap().approval = true;
    let t = rt.boards.submit(legacy, Some("event-1")).unwrap();
    assert!(tick(&rt, &config).await);
    let draft = rt.task("one", &t.id).unwrap();
    assert_eq!(draft.status, Status::Review);
    assert_eq!(draft.output, "Spec for CSV missing");
    assert!(!tick(&rt, &config).await);
    drop(rt);

    let rt = Runtime::open(&path).unwrap();
    let writer = &mut config.workspaces[0].factories[0].agents[0];
    writer.outputs.clear();
    writer.instructions = "Changed {{input}}".into();
    config.validate().unwrap();
    assert!(
        rt.decide("one", &t.id, "changes", " ", draft.version)
            .is_err()
    );
    rt.decide(
        "one",
        &t.id,
        "changes",
        "Include file format",
        draft.version,
    )
    .unwrap();
    assert!(tick(&rt, &config).await);
    let revised = rt.task("one", &t.id).unwrap();
    assert_eq!(revised.status, Status::Review);
    assert_eq!(revised.attempt, 2);
    assert!(revised.output.starts_with("Spec for CSV missing"));
    assert!(revised.output.contains("Include file format"));
    assert!(
        rt.decide("one", &t.id, "approve", "stale", draft.version)
            .is_err()
    );
    assert_eq!(rt.tasks().unwrap().len(), 1);

    let edited = "CSV export regression";
    rt.decide("one", &t.id, "approve", edited, revised.version)
        .unwrap();
    assert!(
        rt.decide("one", &t.id, "approve", "duplicate", revised.version)
            .is_err()
    );
    let duplicate = rt
        .run(
            &config.workspaces[0],
            "writer",
            "CSV missing",
            Some("event-1"),
        )
        .unwrap();
    assert_eq!(duplicate.status, Status::Completed);
    assert_eq!(duplicate.id, t.id);
    assert!(tick(&rt, &config).await);
    assert!(!tick(&rt, &config).await);
    let tasks = rt.tasks().unwrap();
    assert_eq!(tasks.len(), 3);
    let children: Vec<_> = tasks.iter().filter(|child| child.parent == t.id).collect();
    assert_eq!(children.len(), 2);
    assert!(children.iter().all(|child| child.input == edited));
    let dev = children.iter().find(|t| t.board == "specs").unwrap();
    assert_eq!(dev.factory, "development");
    assert_eq!(dev.status, Status::Completed);
    assert_eq!(dev.output, "Fix for CSV export regression");
    let archive = children.iter().find(|t| t.board == "archive").unwrap();
    assert_eq!(archive.status, Status::Queued);
    assert!(archive.agent.is_empty());
    assert!(archive.snapshot.is_none());
}

#[tokio::test]
async fn manual_answers_are_separate_from_approval_and_rejection() {
    let mut c = fixture();
    c.workspaces[0].factories[0].agents[0].provider = "manual".into();
    c.workspaces[0].boards[1].review = true;
    let rt = Runtime::open(":memory:").unwrap();
    let t = rt.run(&c.workspaces[0], "writer", "first", None).unwrap();
    assert!(tick(&rt, &c).await);
    let pending = rt.task("one", &t.id).unwrap();
    assert_eq!(pending.status, Status::Answer);
    assert!(
        rt.decide("one", &t.id, "approve", "", pending.version)
            .is_err()
    );
    assert!(
        rt.decide("one", &t.id, "answer", "", pending.version)
            .is_err()
    );
    let answered = rt
        .decide("one", &t.id, "answer", "A draft", pending.version)
        .unwrap();
    assert_eq!(answered.status, Status::Completed);
    assert_eq!(answered.output, "A draft");
    let held = rt
        .tasks()
        .unwrap()
        .into_iter()
        .find(|task| task.board == "specs")
        .unwrap();
    assert_eq!(held.status, Status::Review);
    assert_eq!(held.parent, answered.id);
    assert!(held.agent.is_empty());
    assert!(
        rt.decide("two", &held.id, "approve", "", held.version)
            .is_err()
    );
    let rejected = rt
        .decide("one", &held.id, "reject", "Not needed", held.version)
        .unwrap();
    assert_eq!(rejected.status, Status::Rejected);
    assert_eq!(rejected.history.last().unwrap().text, "Not needed");
    assert!(
        rt.decide("one", &held.id, "retry", "", rejected.version)
            .is_err()
    );
    assert!(!tick(&rt, &c).await);
    assert_eq!(rt.tasks().unwrap().len(), 3);
}

#[tokio::test]
async fn paused_queues_do_not_block_another_workspace_with_the_same_ids() {
    let c = fixture();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boards.sqlite");
    let rt = Runtime::open(&path).unwrap();
    rt.set_paused("one", true).unwrap();
    let first = rt
        .enqueue(&c.workspaces[0], "inbox", "A", Some("shared"))
        .unwrap();
    let other = rt
        .enqueue(&c.workspaces[1], "inbox", "B", Some("shared"))
        .unwrap();
    assert_ne!(first.id, other.id);
    drop(rt);
    let rt = Runtime::open(&path).unwrap();
    assert_eq!(rt.paused().unwrap(), ["one"]);
    assert!(tick(&rt, &c).await);
    assert!(!tick(&rt, &c).await);
    assert!(rt.task("two", &first.id).is_err());
    assert_eq!(rt.task("two", &other.id).unwrap().output, "Other B");
    assert_eq!(rt.task("one", &first.id).unwrap().status, Status::Queued);
    rt.set_paused("one", false).unwrap();
    assert!(tick(&rt, &c).await);
    assert_eq!(rt.task("one", &first.id).unwrap().status, Status::Completed);
}

#[tokio::test]
async fn a_direct_trigger_bypasses_other_subscribers_and_keeps_its_original_snapshot() {
    let mut c = fixture();
    let worker = &mut c.workspaces[0].factories[1].agents[0];
    worker.watches = vec!["inbox".into()];
    let rt = Runtime::open(":memory:").unwrap();
    let ws = &c.workspaces[0];
    let t = rt
        .run(ws, "developer", "original", Some("hook:reports:1"))
        .unwrap();
    assert_eq!(
        rt.run(ws, "developer", "original", Some("hook:reports:1"))
            .unwrap()
            .id,
        t.id
    );
    let worker = &mut c.workspaces[0].factories[1].agents[0];
    worker.enabled = false;
    worker.instructions = "Different".into();
    assert!(
        rt.run(&c.workspaces[0], "developer", "disabled", None)
            .is_err()
    );
    assert!(!tick(&rt, &c).await);
    c.workspaces[0].factories[1].agents[0].enabled = true;
    assert!(tick(&rt, &c).await);
    let completed = rt.task("one", &t.id).unwrap();
    assert_eq!(completed.agent, "developer");
    assert_eq!(completed.output, "Fix for original");
    assert!(completed.board.is_empty());
    assert_eq!(rt.tasks().unwrap().len(), 1);
}

#[tokio::test]
async fn reattaching_a_removed_board_restores_its_pending_work() {
    let mut c = fixture();
    let rt = Runtime::open(":memory:").unwrap();
    let t = rt
        .enqueue(&c.workspaces[0], "inbox", "Reattach", None)
        .unwrap();
    let removed = c.workspaces[0].boards.remove(0);
    c.workspaces[0].factories[0].agents[0].watches.clear();
    c.validate().unwrap();
    assert!(
        rt.enqueue(&c.workspaces[0], "inbox", "Unknown", None)
            .is_err()
    );
    assert!(!tick(&rt, &c).await);
    c.workspaces[0].boards.push(removed);
    c.workspaces[0].factories[0].agents[0]
        .watches
        .push("inbox".into());
    c.validate().unwrap();
    assert!(tick(&rt, &c).await);
    assert_eq!(rt.task("one", &t.id).unwrap().output, "Spec for Reattach");
}

#[tokio::test]
async fn unknown_session_is_a_durable_failure_and_can_be_retried() {
    let mut c = fixture();
    c.workspaces[0].factories[0].agents[0].provider = "trusted".into();
    let rt = Runtime::open(":memory:").unwrap();
    let t = rt.run(&c.workspaces[0], "writer", "input", None).unwrap();
    assert!(tick(&rt, &c).await);
    let failed = rt.task("one", &t.id).unwrap();
    assert_eq!(failed.status, Status::Failed);
    assert!(failed.error.contains("trusted"));
    assert_eq!(rt.tasks().unwrap().len(), 1);
    let retry = rt
        .decide("one", &t.id, "retry", "", failed.version)
        .unwrap();
    assert_eq!(retry.status, Status::Queued);
    assert!(retry.error.is_empty());
    #[cfg(unix)]
    {
        let sessions = Sessions::from([("trusted".into(), vec!["cat".into()])]);
        assert!(rt.tick(&c, &sessions).await.unwrap());
        let task = rt.task("one", &t.id).unwrap();
        assert_eq!(task.status, Status::Completed);
        assert_eq!(task.output, "Spec for {{input}}\n\ninput\n");
        assert_eq!(task.attempt, 2);
        assert!(task.history.iter().any(|e| e.status == Status::Failed));
    }
}

#[test]
fn simultaneous_submissions_and_claims_have_one_winner() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boards.sqlite");
    let c = fixture();
    let first = Runtime::open(&path).unwrap();
    let second = Runtime::open(&path).unwrap();
    let barrier = Barrier::new(2);
    let submit = |rt: &Runtime| {
        barrier.wait();
        let t = rt
            .enqueue(&c.workspaces[0], "inbox", "message", Some("hook:1"))
            .unwrap();
        barrier.wait();
        (t.id, rt.boards.claim(&c).unwrap().is_some())
    };
    std::thread::scope(|scope| {
        let a = scope.spawn(|| submit(&first));
        let b = submit(&second);
        let a = a.join().unwrap();
        assert_eq!(a.0, b.0);
        assert_ne!(a.1, b.1);
    });
    assert_eq!(first.tasks().unwrap().len(), 1);
}

#[test]
fn a_crashed_worker_cannot_commit_after_expiry_or_retry() {
    let c = fixture();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boards.sqlite");
    let rt = Runtime::open(&path).unwrap();
    rt.run(&c.workspaces[0], "writer", "Lost worker", None)
        .unwrap();
    let mut stale = rt.boards.claim(&c).unwrap().unwrap();
    stale.finish("Old draft".into()).unwrap();
    drop(rt);
    let db = Connection::open(&path).unwrap();
    db.execute("UPDATE factory_tasks SET lease_until=0", [])
        .unwrap();
    let rt = Runtime::open(&path).unwrap();
    assert!(rt.boards.settle(stale.clone()).is_err());
    assert!(rt.boards.claim(&c).unwrap().is_none());
    let failed = rt.task("one", &stale.id).unwrap();
    assert_eq!(failed.status, Status::Failed);
    assert!(failed.error.contains("expired"));
    rt.decide("one", &failed.id, "retry", "", failed.version)
        .unwrap();
    let claim = rt.boards.claim(&c).unwrap().unwrap();
    assert_eq!(claim.attempt, 2);
    assert!(rt.boards.settle(stale).is_err());
    assert_eq!(rt.tasks().unwrap().len(), 1);
}

#[test]
fn a_partial_handoff_rolls_back_both_children_and_parent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boards.sqlite");
    let c = fixture();
    let rt = Runtime::open(&path).unwrap();
    let t = rt.enqueue(&c.workspaces[0], "inbox", "A", None).unwrap();
    let mut draft = rt.boards.claim(&c).unwrap().unwrap();
    draft.finish("result".into()).unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TRIGGER reject_archive BEFORE INSERT ON factory_tasks
         WHEN NEW.board='archive' BEGIN SELECT RAISE(ABORT, 'injected failure'); END;",
    )
    .unwrap();
    assert!(rt.boards.settle(draft.clone()).is_err());
    assert_eq!(rt.tasks().unwrap().len(), 1);
    assert_eq!(rt.task("one", &t.id).unwrap().status, Status::Running);
    db.execute_batch("DROP TRIGGER reject_archive;").unwrap();
    rt.boards.settle(draft.clone()).unwrap();
    assert_eq!(rt.tasks().unwrap().len(), 3);
    assert!(rt.boards.settle(draft).is_err());
    assert_eq!(rt.tasks().unwrap().len(), 3);
}

#[test]
fn first_start_is_safe_across_concurrent_clients() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fresh.sqlite");
    let c = fixture();
    let gate = Barrier::new(8);
    std::thread::scope(|scope| {
        let clients: Vec<_> = (0..8)
            .map(|_| {
                scope.spawn(|| {
                    gate.wait();
                    let rt = Runtime::open(&path).unwrap();
                    rt.enqueue(&c.workspaces[0], "inbox", "Hello", Some("first"))
                        .unwrap()
                        .id
                })
            })
            .collect();
        let ids: std::collections::HashSet<_> = clients
            .into_iter()
            .map(|client| client.join().unwrap())
            .collect();
        assert_eq!(ids.len(), 1);
    });
}

#[test]
fn trigger_history_identifies_the_source_without_disclosing_delivery_keys() {
    let rt = Runtime::open(":memory:").unwrap();
    let mut config = fixture();
    let ws = &mut config.workspaces[0];
    let worker = &mut ws.factories[0].agents[0];
    worker.watches.clear();
    for kind in ["webhook", "slack"] {
        worker.triggers.push(crate::model::Trigger {
            id: format!("inbound-{kind}"),
            kind: kind.into(),
            secret_env: "FACTORY_HOOK_TICKET".into(),
            channel: "C01".into(),
            ..Default::default()
        });
    }
    ws.validate().unwrap();
    for (trigger, source) in [("inbound-webhook", "Webhook"), ("inbound-slack", "Slack")] {
        let submit = || {
            rt.run_triggered(ws, trigger, "Issue", "sensitive-delivery-id")
                .unwrap()
        };
        let t = submit();
        assert_eq!(t.id, submit().id);
        assert_eq!(t.agent, "writer");
        assert_eq!(t.history[0].text, format!("{source} · {trigger}"));
        assert!(
            !serde_json::to_string(&t)
                .unwrap()
                .contains("sensitive-delivery-id")
        );
    }
    assert_eq!(rt.tasks().unwrap().len(), 2);
    ws.factories[0].agents[0].triggers[0].enabled = false;
    assert!(
        rt.run_triggered(ws, "inbound-webhook", "Issue", "2")
            .is_err()
    );
    assert!(rt.run_triggered(ws, "inbound-slack", "Issue", "").is_err());
}

#[test]
fn renewal_extends_a_live_claim_but_cannot_revive_an_expired_one() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("board.sqlite3");
    let config = fixture();
    let board = Arc::new(SqliteBoard::open(&path).unwrap());
    let runtime = Runtime::with_provider(board.clone());
    runtime
        .run(&config.workspaces[0], "writer", "Long job", None)
        .unwrap();
    let claim = board.claim(&config).unwrap().unwrap();
    let db = Connection::open(path).unwrap();
    db.execute("UPDATE factory_tasks SET lease_until=unixepoch()+10", [])
        .unwrap();
    let mut stale = claim.clone();
    stale.version -= 1;
    assert!(board.renew(&stale).is_err());
    board.renew(&claim).unwrap();
    let remaining: i64 = db
        .query_row(
            "SELECT lease_until-unixepoch() FROM factory_tasks",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(remaining > 120);
    db.execute("UPDATE factory_tasks SET lease_until=unixepoch()-1", [])
        .unwrap();
    assert!(board.renew(&claim).is_err());
}

#[tokio::test]
async fn board_review_precedes_assignment_and_output_review_is_independent() {
    let mut config = fixture();
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("reviews.sqlite");
    let rt = Runtime::open(&db).unwrap();
    config.workspaces[0].boards[0].review = true;
    config.workspaces[0].boards[1].review = true;
    let ws = &config.workspaces[0];
    let held = rt.enqueue(ws, "inbox", "original", Some("ticket")).unwrap();
    assert_eq!(held.status, Status::Review);
    assert_eq!(held.output, "original");
    assert_eq!(held.input, held.output);
    assert_eq!(held.board, "inbox");
    assert!(held.agent.is_empty() && held.snapshot.is_none());
    assert_eq!(rt.summary("one").unwrap().review, 1);
    assert!(!tick(&rt, &config).await);
    assert!(
        rt.decide("one", &held.id, "changes", "new draft", held.version)
            .is_err()
    );
    assert!(
        rt.decide("one", &held.id, "approve", " ", held.version)
            .is_err()
    );
    assert!(
        rt.decide("two", &held.id, "approve", "", held.version)
            .is_err()
    );
    assert_eq!(
        rt.enqueue(&config.workspaces[1], "inbox", "other", Some("ticket"))
            .unwrap()
            .status,
        Status::Queued
    );
    assert!(tick(&rt, &config).await);
    drop(rt);

    let rt = Runtime::open(&db).unwrap();
    let released = rt
        .decide("one", &held.id, "approve", "reviewed", held.version)
        .unwrap();
    assert_eq!(released.version, held.version + 1);
    assert_eq!(released.id, held.id);
    assert_eq!(released.status, Status::Queued);
    assert_eq!(released.input, "reviewed");
    assert!(released.output.is_empty() && released.agent.is_empty());
    assert!(
        rt.decide("one", &held.id, "reject", "too late", held.version)
            .is_err()
    );
    let duplicate = rt.enqueue(ws, "inbox", "original", Some("ticket")).unwrap();
    assert_eq!(duplicate.id, held.id);
    assert_eq!(duplicate.input, "reviewed");
    assert_eq!(duplicate.status, Status::Queued);

    assert!(tick(&rt, &config).await);
    let draft = rt.task("one", &held.id).unwrap();
    assert_eq!(draft.status, Status::Completed);
    assert_eq!(draft.agent, "writer");
    assert_eq!(draft.output, "Spec for reviewed");
    let tasks = rt.tasks().unwrap();
    let output = tasks.iter().find(|t| t.board == "specs").unwrap();
    assert_eq!(output.status, Status::Review);
    assert_eq!(output.parent, draft.id);
    assert_eq!(output.output, draft.output);
    assert!(output.agent.is_empty());
    assert!(
        rt.decide("one", &output.id, "changes", "explain", output.version)
            .is_err()
    );
    assert_eq!(rt.tasks().unwrap().len(), tasks.len());
    assert!(!tick(&rt, &config).await);
}

#[tokio::test]
async fn handoffs_remember_board_reviews_across_rewiring_and_restart() {
    let mut config = fixture();
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("reviews.sqlite");
    let rt = Runtime::open(&db).unwrap();
    let ws = &mut config.workspaces[0];
    ws.boards[1].review = true;
    ws.boards[2].review = true;
    ws.factories[0].agents[0].provider = "manual".into();
    let t = rt.enqueue(ws, "inbox", "issue", None).unwrap();
    assert!(tick(&rt, &config).await);
    let draft = rt.task("one", &t.id).unwrap();
    assert_eq!(draft.status, Status::Answer);
    drop(rt);
    for board in &mut config.workspaces[0].boards {
        board.review = false;
    }
    let rt = Runtime::open(&db).unwrap();
    rt.decide("one", &t.id, "answer", "spec", draft.version)
        .unwrap();
    assert!(!tick(&rt, &config).await);
    let tasks = rt.tasks().unwrap();
    let children: Vec<_> = tasks.iter().filter(|task| task.parent == t.id).collect();
    assert_eq!(children.len(), 2);
    for child in children {
        assert_eq!(child.status, Status::Review);
        assert_eq!(child.output, "spec");
        assert!(child.agent.is_empty());
        let edited = if child.board == "specs" {
            ""
        } else {
            "publish this"
        };
        let ready = rt
            .decide("one", &child.id, "approve", edited, child.version)
            .unwrap();
        assert_eq!(ready.status, Status::Queued);
        assert_eq!(ready.parent, t.id);
        assert!(ready.output.is_empty());
    }
    assert!(tick(&rt, &config).await);
    assert!(!tick(&rt, &config).await);
    let tasks = rt.tasks().unwrap();
    assert_eq!(tasks.len(), 3);
    let developer = tasks.iter().find(|task| task.board == "specs").unwrap();
    assert_eq!(developer.output, "Fix for spec");
    let terminal = tasks.iter().find(|task| task.board == "archive").unwrap();
    assert_eq!(terminal.status, Status::Queued);
    assert_eq!(terminal.input, "publish this");
    assert!(terminal.agent.is_empty());
}

#[tokio::test]
async fn board_trigger_rejection_is_durable_while_direct_runs_bypass_input_review() {
    let mut config = fixture();
    let rt = Runtime::open(":memory:").unwrap();
    let ws = &mut config.workspaces[0];
    ws.boards[0].review = true;
    ws.boards[0].triggers.push(crate::model::Trigger {
        id: "ticket".into(),
        kind: "webhook".into(),
        secret_env: "FACTORY_HOOK_TICKET".into(),
        ..Default::default()
    });
    ws.boards[2].review = true;
    ws.validate().unwrap();
    let delivery = || {
        rt.run_triggered(ws, "ticket", "first", "delivery-id")
            .unwrap()
    };
    let held = delivery();
    assert_eq!(held.status, Status::Review);
    assert_eq!(held.history[0].text, "Webhook · ticket");
    assert!(held.trigger_revision.is_some());
    assert_eq!(delivery().id, held.id);
    rt.decide("one", &held.id, "reject", "spam", held.version)
        .unwrap();
    assert_eq!(delivery().status, Status::Rejected);
    let direct = rt.run(ws, "writer", "direct", None).unwrap();
    assert_eq!(direct.status, Status::Queued);
    ws.boards[1].review = true;
    ws.boards[2].review = false;
    assert!(tick(&rt, &config).await);
    let tasks = rt.tasks().unwrap();
    assert_eq!(tasks.len(), 4);
    assert_eq!(
        tasks.iter().find(|t| t.board == "specs").unwrap().status,
        Status::Queued
    );
    assert_eq!(
        tasks.iter().find(|t| t.board == "archive").unwrap().status,
        Status::Review
    );
    assert_eq!(rt.task("one", &held.id).unwrap().status, Status::Rejected);
}

#[test]
fn competing_board_approvals_release_one_task_to_one_watcher() {
    let mut config = fixture();
    config.workspaces[0].boards[0].review = true;
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("race.sqlite");
    let a = Runtime::open(&db).unwrap();
    let b = Runtime::open(&db).unwrap();
    let held = a
        .enqueue(&config.workspaces[0], "inbox", "input", None)
        .unwrap();
    let barrier = Barrier::new(2);
    let release = |rt: &Runtime, text: &str| {
        barrier.wait();
        let won = rt
            .decide("one", &held.id, "approve", text, held.version)
            .is_ok();
        barrier.wait();
        (won, rt.boards.claim(&config).unwrap())
    };
    std::thread::scope(|scope| {
        let first = scope.spawn(|| release(&a, "first"));
        let (right, second) = release(&b, "second");
        let (left, first) = first.join().unwrap();
        assert_ne!(left, right);
        assert_ne!(first.is_some(), second.is_some());
        let claimed = first.or(second).unwrap();
        assert_eq!(claimed.id, held.id);
        assert_eq!(claimed.input, if left { "first" } else { "second" });
    });
    assert_eq!(a.tasks().unwrap().len(), 1);
}

#[test]
fn absent_review_fields_preserve_existing_definitions_and_tasks() {
    let mut config = fixture();
    assert!(!config.workspaces[0].boards[0].review);
    let rt = Runtime::open(":memory:").unwrap();
    let task = rt
        .run(&config.workspaces[0], "writer", "test", None)
        .unwrap();
    let json = serde_json::to_value(task).unwrap();
    assert!(json.get("review_outputs").is_none());
    assert!(
        serde_json::from_value::<Task>(json)
            .unwrap()
            .review_outputs
            .is_empty()
    );
    let yaml = serde_yaml_ng::to_string(&config).unwrap();
    assert!(!yaml.contains("review:"));
    config.workspaces[0].boards[0].review = true;
    let yaml = serde_yaml_ng::to_string(&config).unwrap();
    assert!(Config::parse(yaml.as_bytes()).unwrap().workspaces[0].boards[0].review);
}

#[test]
fn channel_assignment_is_durable_and_only_one_concurrent_pickup_wins() {
    let mut config = fixture();
    config.workspaces[0].boards[0].review = true;
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("pickup.sqlite");
    let first = Runtime::open(&db).unwrap();
    let second = Runtime::open(&db).unwrap();
    let ws = &config.workspaces[0];
    let held = first
        .enqueue(ws, "inbox", "Review me", Some("delivery"))
        .unwrap();
    assert!(
        serde_json::to_value(&held)
            .unwrap()
            .get("assignee")
            .is_none()
    );
    assert!(
        first
            .assign("two", &held.id, "alice", held.version)
            .is_err()
    );
    let barrier = Barrier::new(2);
    let pickup = |rt: &Runtime, id: &str| {
        barrier.wait();
        rt.assign("one", &held.id, id, held.version)
    };
    let winner = std::thread::scope(|scope| {
        let left = scope.spawn(|| pickup(&first, "alice"));
        let right = pickup(&second, "bob");
        let left = left.join().unwrap();
        assert_ne!(left.is_ok(), right.is_ok());
        left.or(right).unwrap()
    });
    assert_eq!(winner.version, held.version + 1);
    assert_eq!(winner.status, Status::Review);
    assert_eq!(winner.output, held.output);
    assert!(winner.agent.is_empty());
    assert!(first.boards.claim(&config).unwrap().is_none());
    assert!(
        first
            .decide("one", &held.id, "approve", "", held.version)
            .is_err()
    );
    drop(first);
    drop(second);

    let rt = Runtime::open(&db).unwrap();
    let saved = rt.enqueue(ws, "inbox", "Retry", Some("delivery")).unwrap();
    assert_eq!(saved.id, held.id);
    assert_eq!(saved.assignee, winner.assignee);
    assert_eq!(
        saved.history.last().unwrap().text,
        format!("Assigned to {}", winner.assignee)
    );
    let unchanged = rt
        .assign("one", &held.id, &saved.assignee, saved.version)
        .unwrap();
    assert_eq!(unchanged.version, saved.version);
    let released = rt.assign("one", &held.id, "", saved.version).unwrap();
    assert!(released.assignee.is_empty());
    assert_eq!(released.version, saved.version + 1);
    assert_eq!(
        released.history.last().unwrap().text,
        format!("Released assignment for {}", winner.assignee)
    );
    assert!(
        rt.assign("one", &held.id, "charlie", saved.version)
            .is_err()
    );
    let claimed = rt
        .assign("one", &held.id, "charlie", released.version)
        .unwrap();
    assert!(
        rt.decide("one", &held.id, "changes", "invalid", claimed.version)
            .is_err()
    );
    assert_eq!(rt.task("one", &held.id).unwrap().assignee, "charlie");
    let approved = rt
        .decide("one", &held.id, "approve", "Edited", claimed.version)
        .unwrap();
    assert_eq!(approved.status, Status::Queued);
    assert!(approved.assignee.is_empty());
    assert_eq!(approved.input, "Edited");
    assert!(
        rt.assign("one", &held.id, "alice", approved.version)
            .is_err()
    );
    assert_eq!(rt.tasks().unwrap().len(), 1);
}

#[tokio::test]
async fn assigning_a_manual_answer_cannot_publish_or_leak_to_successors() {
    let mut config = fixture();
    let ws = &mut config.workspaces[0];
    ws.factories[0].agents[0].provider = "manual".into();
    ws.boards[1].review = true;
    let rt = Runtime::open(":memory:").unwrap();
    let direct = rt.run(ws, "writer", "No board", None).unwrap();
    let queued = rt.enqueue(ws, "inbox", "On board", None).unwrap();
    assert!(tick(&rt, &config).await);
    let direct = rt.task("one", &direct.id).unwrap();
    assert_eq!(direct.status, Status::Answer);
    assert!(
        rt.assign("one", &direct.id, "alice", direct.version)
            .is_err()
    );
    assert!(tick(&rt, &config).await);
    let answer = rt.task("one", &queued.id).unwrap();
    assert_eq!(answer.status, Status::Answer);
    let assigned = rt
        .assign("one", &answer.id, "alice", answer.version)
        .unwrap();
    let reassigned = rt
        .assign("one", &answer.id, "bob", assigned.version)
        .unwrap();
    assert_eq!(reassigned.agent, "writer");
    assert_eq!(reassigned.assignee, "bob");
    assert_eq!(reassigned.status, Status::Answer);
    assert_eq!(reassigned.attempt, answer.attempt);
    assert_eq!(rt.tasks().unwrap().len(), 2);
    assert!(
        rt.decide("one", &answer.id, "answer", "stale", assigned.version)
            .is_err()
    );
    let completed = rt
        .decide("one", &answer.id, "answer", "Draft", reassigned.version)
        .unwrap();
    assert!(completed.assignee.is_empty());
    assert_eq!(completed.status, Status::Completed);
    assert!(
        rt.assign("one", &answer.id, "alice", completed.version)
            .is_err()
    );
    let tasks = rt.tasks().unwrap();
    assert_eq!(tasks.len(), 4);
    assert!(tasks.iter().all(|t| t.assignee.is_empty()));
    let review = tasks.iter().find(|t| t.board == "specs").unwrap();
    let assigned = rt
        .assign("one", &review.id, "charlie", review.version)
        .unwrap();
    let rejected = rt
        .decide("one", &review.id, "reject", "", assigned.version)
        .unwrap();
    assert!(rejected.assignee.is_empty());
    assert_eq!(rejected.status, Status::Rejected);
    assert_eq!(rt.tasks().unwrap().len(), 4);
}

#[test]
fn expired_t3_attempt_is_reclaimed_once_and_stale_workers_cannot_publish() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boards.sqlite");
    let mut config = fixture();
    config.workspaces[0].factories[0].agents[0].provider = "t3-connect".into();
    let first = Runtime::open(&path).unwrap();
    first
        .run(
            &config.workspaces[0],
            "writer",
            "Research",
            Some("original"),
        )
        .unwrap();
    let mut original = first.boards.claim(&config).unwrap().unwrap();
    assert!(!original.reconnecting_to_t3());
    drop(first);

    let db = Connection::open(&path).unwrap();
    let a = Runtime::open(&path).unwrap();
    let b = Runtime::open(&path).unwrap();
    // Restarting alone does not invalidate a lease held by another process.
    assert!(
        a.boards
            .claim_or_resume(&config, &|_| panic!("live lease"))
            .unwrap()
            .is_none()
    );
    db.execute("UPDATE factory_tasks SET lease_until=0", [])
        .unwrap();
    let receipt = |task: &Task| {
        task.workspace == "one" && task.id == original.id && task.attempt == original.attempt
    };
    let gate = Barrier::new(2);
    let race = |rt: &Runtime| {
        gate.wait();
        rt.boards.claim_or_resume(&config, &receipt).unwrap()
    };
    let mut resumed = std::thread::scope(|scope| {
        let claim = scope.spawn(|| race(&a));
        let second = race(&b);
        let first = claim.join().unwrap();
        assert_ne!(first.is_some(), second.is_some());
        first.or(second).unwrap()
    });
    assert!(resumed.reconnecting_to_t3());
    assert_eq!(resumed.id, original.id);
    assert_eq!(resumed.attempt, 1);
    assert_eq!(resumed.version, original.version + 1);
    assert_eq!(
        resumed.history.last().unwrap().text,
        "Reconnecting to T3 Code"
    );
    assert!(b.boards.renew(&original).is_err());
    original.finish("Stale result".into()).unwrap();
    assert!(b.boards.settle(original).is_err());

    a.boards.renew(&resumed).unwrap();
    resumed.finish("Fresh result".into()).unwrap();
    a.boards.settle(resumed.clone()).unwrap();
    assert!(b.boards.settle(resumed.clone()).is_err());
    let tasks = b.tasks().unwrap();
    assert_eq!(tasks.len(), 3);
    assert_eq!(
        tasks
            .iter()
            .filter(|task| task.parent == resumed.id && task.input == "Fresh result")
            .count(),
        2
    );
}

#[test]
fn expired_t3_without_receipt_fails_and_only_explicit_retry_starts_a_new_attempt() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boards.sqlite");
    let mut config = fixture();
    config.workspaces[0].factories[0].agents[0].provider = "t3-connect".into();
    let rt = Runtime::open(&path).unwrap();
    let task = rt
        .run(&config.workspaces[0], "writer", "Research", None)
        .unwrap();
    rt.boards.claim(&config).unwrap().unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute("UPDATE factory_tasks SET lease_until=0", [])
        .unwrap();
    assert!(
        rt.boards
            .claim_or_resume(&config, &|_| false)
            .unwrap()
            .is_none()
    );
    let failed = rt.task("one", &task.id).unwrap();
    assert_eq!(failed.status, Status::Failed);
    rt.decide("one", &failed.id, "retry", "", failed.version)
        .unwrap();
    let next = rt
        .boards
        .claim_or_resume(&config, &|_| true)
        .unwrap()
        .unwrap();
    assert_eq!(next.attempt, 2);
    assert!(!next.reconnecting_to_t3());
}

#[tokio::test]
async fn revision_uses_completed_producer_and_preserves_delivery() {
    let dir = tempfile::tempdir().unwrap();
    let rt = Runtime::open(dir.path().join("tasks.sqlite")).unwrap();
    let mut cfg = fixture();
    let ws = &cfg.workspaces[0];
    let submitted = rt.run(ws, "writer", "Invoice", None).unwrap();
    assert!(
        rt.send_back(ws, &submitted.id, submitted.version, "Check")
            .is_err()
    );
    tick(&rt, &cfg).await;
    let original = rt.task("one", &submitted.id).unwrap();
    let output = rt
        .tasks()
        .unwrap()
        .into_iter()
        .find(|t| t.board == "archive")
        .unwrap();
    assert!(
        rt.send_back(ws, &output.id, output.version + 1, "Check")
            .is_err()
    );
    assert!(
        rt.send_back(&cfg.workspaces[1], &output.id, output.version, "Check")
            .is_err()
    );
    assert!(rt.send_back(ws, &output.id, output.version, "  ").is_err());
    let follow = rt
        .send_back(ws, &output.id, output.version, "Check")
        .unwrap();
    assert_eq!(follow.agent, "writer");
    assert_eq!(follow.revision_of, original.id);
    assert_eq!(follow.input, "Invoice");
    assert_eq!(follow.feedback, "Check");
    assert_eq!(
        follow.id,
        rt.send_back(ws, &original.id, original.version, "Check")
            .unwrap()
            .id
    );
    assert_eq!(rt.task("one", &output.id).unwrap().version, output.version);
    cfg.workspaces[0].factories[0].agents[0].enabled = false;
    assert!(
        rt.send_back(
            &cfg.workspaces[0],
            &original.id,
            original.version,
            "New request"
        )
        .is_err()
    );
}

#[tokio::test]
async fn selective_handoffs_validate_before_delivery_and_survive_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("routing.sqlite");
    let mut cfg = fixture();
    let ws = &mut cfg.workspaces[0];
    ws.boards[1].review = true;
    let writer = &mut ws.factories[0].agents[0];
    writer.instructions = "{{input}}".into();
    writer.agent_routing = true;
    let rt = Runtime::open(&path).unwrap();
    let both = r#"{"summary":"Report and questions","tasks":[{"board":"archive","text":"Report"},{"board":"specs","text":"Confirm URL?"},{"board":"specs","text":"Confirm author?"}]}"#;
    let original = rt.run(ws, "writer", both, Some("event")).unwrap();
    assert_eq!(
        rt.run(ws, "writer", both, Some("event")).unwrap().id,
        original.id
    );
    let mut claim = rt.boards.claim(&cfg).unwrap().unwrap();
    claim.finish(both.into()).unwrap();
    rt.boards.settle(claim.clone()).unwrap();
    assert!(rt.boards.settle(claim).is_err());
    drop(rt);
    let rt = Runtime::open(&path).unwrap();
    let children: Vec<_> = rt
        .tasks()
        .unwrap()
        .into_iter()
        .filter(|t| t.parent == original.id)
        .collect();
    assert_eq!(children.len(), 3);
    assert_eq!(children[0].output, "Confirm author?");
    assert_eq!(children[1].status, Status::Review);
    assert_eq!(children[2].input, "Report");
    assert_eq!(children[2].status, Status::Queued);
    let item = &children[1];
    rt.decide("one", &item.id, "approve", "", item.version)
        .unwrap();
    assert!(
        rt.decide("one", &item.id, "approve", "", item.version)
            .is_err()
    );
    assert_eq!(
        rt.task("one", &children[0].id).unwrap().status,
        Status::Review
    );
}

#[tokio::test]
async fn agent_can_skip_outputs_and_never_broadcasts_on_malformed_results() {
    let dir = tempfile::tempdir().unwrap();
    let rt = Runtime::open(dir.path().join("routing.sqlite")).unwrap();
    let mut cfg = fixture();
    let writer = &mut cfg.workspaces[0].factories[0].agents[0];
    writer.agent_routing = true;
    writer.instructions = "{{input}}".into();
    let ws = &cfg.workspaces[0];
    for (input, status, count) in [
        (
            r#"{"summary":"OK","tasks":[{"board":"archive","text":"Report"}]}"#,
            Status::Completed,
            1,
        ),
        (
            r#"{"summary":"No action","tasks":[]}"#,
            Status::Completed,
            0,
        ),
        ("Plain text", Status::Failed, 0),
        (
            r#"{"summary":"Bad","tasks":[{"board":"archive","text":"Report"},{"board":"inbox","text":"No"}]}"#,
            Status::Failed,
            0,
        ),
        (
            r#"{"summary":"Duplicate","tasks":[{"board":"archive","text":"A"},{"board":"archive","text":"A"}]}"#,
            Status::Failed,
            0,
        ),
    ] {
        let id = rt.run(ws, "writer", input, None).unwrap().id;
        assert!(tick(&rt, &cfg).await);
        assert_eq!(rt.task("one", &id).unwrap().status, status);
        assert_eq!(
            rt.tasks()
                .unwrap()
                .iter()
                .filter(|t| t.parent == id)
                .count(),
            count
        );
    }
}

#[test]
fn scoped_artifacts_survive_restart_and_do_not_cross_channels() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("artifacts.sqlite");
    let mut cfg = fixture();
    let ws = &mut cfg.workspaces[0];
    ws.factories[0].agents[0].agent_routing = true;
    ws.boards[1].review = true;
    let rt = Runtime::open(&path).unwrap();
    rt.run(ws, "writer", "work", Some("key")).unwrap();
    let mut claim = rt.boards.claim(&cfg).unwrap().unwrap();
    let result = r#"{"summary":"Done","artifacts":[{"url":"https://example.org/internal.pdf"}],"tasks":[{"board":"specs","text":"Review","artifacts":[{"url":"https://github.com/acme/docs/pull/33","title":"Update docs"}]},{"board":"archive","text":"Question"}]}"#;
    claim.finish(result.into()).unwrap();
    rt.boards.settle(claim.clone()).unwrap();
    assert!(rt.boards.settle(claim).is_err());
    drop(rt);
    let rt = Runtime::open(path).unwrap();
    let tasks = rt.tasks().unwrap();
    assert_eq!(tasks.len(), 3);
    let review = tasks.iter().find(|t| t.board == "specs").unwrap();
    assert_eq!(review.input_artifacts.len(), 1);
    assert_eq!(review.input_artifacts[0].kind, "pull_request");
    assert!(
        tasks
            .iter()
            .find(|t| t.board == "archive")
            .unwrap()
            .input_artifacts
            .is_empty()
    );
    let next = rt
        .decide("one", &review.id, "approve", "Reviewed", review.version)
        .unwrap();
    assert_eq!(next.input_artifacts, review.input_artifacts);
    assert!(
        rt.decide("one", &review.id, "approve", "", review.version)
            .is_err()
    );
}

#[test]
fn artifacts_detect_links_validate_explicit_references_and_preserve_plain_results() {
    let refs = artifacts::detect(
        "PR [#33](https://github.com/acme/docs/pull/33). https://github.com/acme/docs/pull/33 https://linear.app/acme/issue/WEB-1 https://example.org/picture.png https://example.org/paper.pdf https://demo.vercel.app https://example.org/bundle.zip",
    );
    assert_eq!(
        refs.iter().map(|a| a.kind.as_str()).collect::<Vec<_>>(),
        [
            "pull_request",
            "linear_issue",
            "image",
            "document",
            "deployment",
            "file"
        ]
    );
    assert!(
        artifacts::detect(
            "https://github.com.evil.io/acme/docs/pull/33 https://github.com/acme/docs/issues/33"
        )
        .is_empty()
    );
    for url in [
        "javascript:alert(1)",
        "https://user:pass@example.org",
        "http://example.org",
        "file:///secret",
    ] {
        let text = serde_json::json!({"summary":"Report","artifacts":[{"url":url}]}).to_string();
        assert!(artifacts::broadcast(text).is_err());
    }
    let (text,refs)=artifacts::broadcast(r#"{"summary":"Report","artifacts":[{"url":"https://example.org/download","kind":"file"}]}"#.into()).unwrap();
    assert_eq!(text, "Report");
    assert_eq!(refs[0].kind, "file");
    let (_, refs) = artifacts::broadcast(r#"{"summary":"Published","artifacts":[{"url":"https://github.com/acme/example.com/pull/34","kind":"document","title":"SEO"}]}"#.into()).unwrap();
    assert_eq!(refs[0].kind, "pull_request");
    assert_eq!(refs[0].title, "SEO");
    assert_eq!(
        artifacts::broadcast("plain".into()).unwrap(),
        ("plain".into(), vec![])
    );
}

#[tokio::test]
async fn linked_metrics_only_apply_after_valid_agent_delivery() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("tasks.sqlite3");
    let rt = Runtime::open(&path).unwrap();
    let mut cfg = fixture();
    let factory = &mut cfg.workspaces[0].factories[0];
    factory.layout = json!({"annotations":[
        {"id":"counter","type":"metric","agentId":"writer","metric":"pages","operation":"increment","guidance":"Count newly published pages"},
        {"id":"kpi","type":"metric","agentId":"writer","metric":"clicks"}
    ]});
    let agent = &mut factory.agents[0];
    agent.agent_routing = true;
    agent.instructions = "{{input}}".into();
    cfg.validate().unwrap();
    let ws = &cfg.workspaces[0];
    let report = json!({"summary":"Published","tasks":[{"board":"archive","text":"Page report"}],"metrics":{"pages":3,"clicks":0}});
    let run = rt
        .run(ws, "writer", &report.to_string(), Some("publish-1"))
        .unwrap();
    assert!(run.routing_prompt().contains("Count newly published pages"));
    assert!(run.routing_prompt().contains("increment"));
    assert!(rt.tick(&cfg, &Sessions::new()).await.unwrap());
    let saved = rt.task("one", &run.id).unwrap();
    assert_eq!(saved.output, "Published");
    assert_eq!(saved.status, Status::Completed);
    assert_eq!(saved.measurements["pages"], 3.);
    assert_eq!(saved.measurements["clicks"], 0.);
    let children: Vec<_> = rt
        .tasks()
        .unwrap()
        .into_iter()
        .filter(|t| t.parent == run.id)
        .collect();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].input, "Page report");
    assert!(children[0].measurements.is_empty());
    assert_eq!(
        rt.run(ws, "writer", &report.to_string(), Some("publish-1"))
            .unwrap()
            .id,
        run.id
    );
    for bad in [json!({"pages":1,"unlinked":8}), json!({"pages":"four"})] {
        let mut invalid = report.clone();
        invalid["metrics"] = bad;
        let mut task = run.clone();
        task.measurements.clear();
        assert!(task.finish(invalid.to_string()).is_err());
        assert!(task.measurements.is_empty());
    }
    let mut invalid = report.clone();
    invalid["tasks"][0]["board"] = json!("unconnected");
    let failed = rt.run(ws, "writer", &invalid.to_string(), None).unwrap();
    rt.tick(&cfg, &Sessions::new()).await.unwrap();
    assert_eq!(rt.task("one", &failed.id).unwrap().status, Status::Failed);
    drop(rt);
    let db = Connection::open(&path).unwrap();
    let values: (i64, f64) = db
        .query_row(
            "SELECT count(*),sum(value) FROM samples WHERE workspace='one'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(values, (2, 3.));
}

#[test]
fn broadcast_extracts_only_explicit_measurements_and_keeps_links() {
    use serde_json::json;
    let mut cfg = fixture();
    cfg.workspaces[0].factories[0].layout =
        json!({"annotations":[{"type":"metric","agentId":"writer","metric":"pages"}]});
    let mut task = Runtime::direct(&cfg.workspaces[0], "writer", "brief", "Direct run").unwrap();
    assert_eq!(task.metric_links["pages"].operation, "record");
    let mut skipped = task.clone();
    skipped.finish("No data available".into()).unwrap();
    assert!(skipped.measurements.is_empty());
    task.finish(
        r#"{"summary":"See https://github.com/acme/test/pull/7","metrics":{"pages":2}}"#.into(),
    )
    .unwrap();
    assert_eq!(task.measurements["pages"], 2.);
    assert_eq!(task.artifacts.len(), 1);
    assert!(task.successors().all(|t| t.input == task.output));
    let bad = &mut cfg.workspaces[0].factories[0].layout["annotations"];
    bad[0]["operation"] = json!("delete");
    assert!(cfg.validate().is_err());
}

#[test]
fn acknowledgement_keeps_history_and_replacement_is_atomic_and_scoped() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("tasks.sqlite3");
    let config = fixture();
    let ws = &config.workspaces[0];
    let rt = Runtime::open(&path).unwrap();
    let failure = || {
        let mut task = Task::new("one", "Original").arrive("inbox", false, "Created");
        task.fail("Original failure".into());
        rt.boards.submit(task, None).unwrap()
    };
    let first = failure();
    assert_eq!(rt.summary("one").unwrap().failed, 1);
    let ack = rt
        .decide("one", &first.id, "acknowledge", "", first.version)
        .unwrap();
    assert!(ack.acknowledged);
    assert_eq!(ack.status, Status::Failed);
    assert_eq!(ack.error, first.error);
    assert_eq!(ack.history.len(), first.history.len() + 1);
    assert_eq!(rt.summary("one").unwrap().failed, 0);
    for version in [first.version, ack.version] {
        assert!(
            rt.decide("one", &first.id, "acknowledge", "", version)
                .is_err()
        );
    }
    let second = failure();
    let source = TaskSource {
        id: second.id.clone(),
        version: second.version,
    };
    assert!(
        rt.enqueue_from(&config.workspaces[1], "inbox", "New", None, Some(&source))
            .is_err()
    );
    assert!(
        rt.run_from(ws, "writer", "New", None, Some(&source))
            .is_err()
    );
    assert!(
        rt.enqueue_from(ws, "archive", "New", None, Some(&source))
            .is_err()
    );
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TRIGGER abort_ack BEFORE UPDATE ON factory_tasks BEGIN SELECT RAISE(ABORT,'simulate error'); END;").unwrap();
    assert!(
        rt.enqueue_from(ws, "inbox", "New", None, Some(&source))
            .is_err()
    );
    assert_eq!(rt.tasks().unwrap().len(), 2);
    assert_eq!(rt.summary("one").unwrap().failed, 1);
    db.execute_batch("DROP TRIGGER abort_ack").unwrap();
    let replacement = rt
        .enqueue_from(ws, "inbox", "New", None, Some(&source))
        .unwrap();
    assert_eq!(replacement.replaces, second.id);
    assert!(
        rt.enqueue_from(ws, "inbox", "Edited", None, Some(&source))
            .is_err()
    );
    assert_eq!(replacement.status, Status::Queued);
    drop(rt);
    let rt = Runtime::open(path).unwrap();
    assert!(rt.task("one", &first.id).unwrap().acknowledged);
    assert!(rt.task("one", &second.id).unwrap().acknowledged);
    assert_eq!(rt.summary("one").unwrap().failed, 0);
    assert_eq!(
        rt.enqueue_from(ws, "inbox", "New", None, Some(&source))
            .unwrap()
            .id,
        replacement.id
    );
    assert!(
        rt.enqueue_from(ws, "inbox", "New", Some("different"), Some(&source))
            .is_err()
    );
    assert!(
        rt.decide("one", &second.id, "retry", "", second.version)
            .is_err()
    );
    assert_eq!(rt.tasks().unwrap().len(), 3);
}

#[test]
fn legacy_replacements_match_only_the_original_failure_version_once() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("tasks.sqlite3");
    let rt = Runtime::open(&path).unwrap();
    let ws = &fixture().workspaces[0];
    let mut ids = vec![];
    for delta in [0, 1] {
        let mut task = Runtime::direct(ws, "writer", "Old", "Direct run").unwrap();
        task.fail("Submit a new task after connecting T3.".into());
        let old = rt.boards.submit(task, None).unwrap();
        let key = format!(
            "request:agent:writer:fresh-{}-{}",
            old.id,
            old.version + delta
        );
        let new = rt.run(ws, "writer", "New", Some(&key)).unwrap();
        ids.push((old, new));
    }
    drop(rt);
    Connection::open(&path)
        .unwrap()
        .execute_batch("DROP TABLE factory_task_migrations")
        .unwrap();
    for _ in 0..2 {
        let rt = Runtime::open(&path).unwrap();
        for (i, (old, new)) in ids.iter().enumerate() {
            let saved = rt.task("one", &old.id).unwrap();
            assert_eq!(saved.acknowledged, i == 0);
            assert_eq!(saved.version, old.version + u64::from(i == 0));
            assert_eq!(rt.task("one", &new.id).unwrap().replaces == old.id, i == 0);
        }
    }
}

#[test]
fn maintenance_pairs_cards_deduplicates_and_closes_only_the_verified_issue() {
    let home = tempfile::tempdir().unwrap();
    let file = home.path().join("factory.yaml");
    std::fs::write(&file, include_bytes!("../../factory.yaml")).unwrap();
    let service = crate::service::Service::open(&file).unwrap();
    let action = serde_json::json!({"action":"design","workspace":"studio","edits":[
        {"op":"create_from_template","id":"web","name":"Web","template":"maintenance","repository":"org/web","sentry":"org/project"}]});
    let preview = service
        .execute(serde_json::from_value(action).unwrap())
        .unwrap();
    let mut ws: Workspace = serde_json::from_value(preview["preview"].clone()).unwrap();
    for agent in &mut ws.factories.last_mut().unwrap().agents {
        agent.enabled = true;
        agent.provider = "mock".into();
    }
    let cfg = Config {
        version: 1,
        workspaces: vec![ws.clone()],
    };
    let db = home.path().join("queue.sqlite3");
    let rt = Runtime::open(&db).unwrap();
    let scan = |runtime: &Runtime| {
        runtime.run(&ws, "web-sentry", "Detect", None).unwrap();
        let mut detector = runtime.boards.claim(&cfg).unwrap().unwrap();
        assert_eq!(detector.agent, "web-sentry");
        detector
            .finish(
                serde_json::json!({"summary":"Two issues","tasks":[
                  {"board":"web-issues","text":"SENTRY WEB-A 11\nLogin"},
                  {"board":"web-issues","text":"SENTRY WEB-B 22\nPost"},
                  {"board":"web-issues","text":"SENTRY WEB-A 11\nDuplicate"}
                ]})
                .to_string(),
            )
            .unwrap();
        runtime.boards.settle(detector.clone()).unwrap();
        assert!(runtime.boards.settle(detector).is_err());
    };
    scan(&rt);
    let mut a = rt.boards.claim(&cfg).unwrap().unwrap();
    assert_eq!(a.agent, "web-sentry-fix");
    assert!(rt.boards.claim(&cfg).unwrap().is_none());
    scan(&rt);
    let cards = |runtime: &Runtime| {
        runtime
            .tasks()
            .unwrap()
            .into_iter()
            .filter(|t| t.status == Status::Review)
            .collect::<Vec<_>>()
    };
    assert_eq!(cards(&rt).len(), 2);
    let key = super::maintenance::issue(&a.input).unwrap().to_owned();
    a.finish(format!("Verified\nSENTRY_RESUELTO {key}"))
        .unwrap();
    assert!(a.resolved());
    rt.boards.settle(a).unwrap();
    drop(rt);
    let rt = Runtime::open(&db).unwrap();
    assert_eq!(cards(&rt).len(), 1);
    let mut next = rt.boards.claim(&cfg).unwrap().unwrap();
    next.finish(format!("SENTRY_RESUELTO {key}")).unwrap();
    assert!(!next.resolved());
    rt.boards.settle(next).unwrap();
    assert_eq!(cards(&rt).len(), 1);
    assert!(rt.boards.claim(&cfg).unwrap().is_none());
    scan(&rt);
    assert_eq!(cards(&rt).len(), 2);
}

/// A store that another process keeps locked for the first calls.
struct Locked {
    busy: u32,
    calls: std::sync::Mutex<u32>,
}

impl Locked {
    fn new(busy: u32) -> (Arc<Self>, Runtime) {
        let board = Arc::new(Self {
            busy,
            calls: Default::default(),
        });
        (board.clone(), Runtime::with_provider(board))
    }
    fn call(&self) -> Result<()> {
        let mut calls = self.calls.lock().unwrap();
        *calls += 1;
        if *calls <= self.busy {
            Err(BUSY.into())
        } else {
            Ok(())
        }
    }
    fn calls(&self) -> u32 {
        *self.calls.lock().unwrap()
    }
}

impl BoardProvider for Locked {
    fn submit(&self, _: Task, _: Option<&str>) -> Result<Task> {
        unimplemented!()
    }
    fn tasks(&self) -> Result<Vec<Task>> {
        unimplemented!()
    }
    fn task(&self, _: &str, _: &str) -> Result<Task> {
        unimplemented!()
    }
    fn paused(&self) -> Result<Vec<String>> {
        unimplemented!()
    }
    fn set_paused(&self, _: &str, _: bool) -> Result<()> {
        unimplemented!()
    }
    fn claim(&self, _: &Config) -> Result<Option<Task>> {
        unimplemented!()
    }
    fn renew(&self, _: &Task) -> Result<()> {
        self.call()
    }
    fn settle(&self, task: Task) -> Result<Task> {
        self.call().map(|()| task)
    }
}

#[tokio::test(start_paused = true)]
async fn a_locked_store_delays_renewals_and_results_without_losing_them() {
    let task = Task::new("one", "Work");
    let work = async {
        tokio::time::sleep(Duration::from_secs(100)).await;
        Ok("Done".to_owned())
    };
    // Renewals at 45, 46, 47 and then 92 seconds.
    let (board, runtime) = Locked::new(2);
    assert_eq!(runtime.hold_claim(&task, work).await.unwrap(), "Done");
    assert_eq!(board.calls(), 4);

    let (board, runtime) = Locked::new(3);
    runtime.settle_claim(task.clone()).await.unwrap();
    assert_eq!(board.calls(), 4);

    // An expired claim can no longer publish, so do not wait forever.
    let (_, runtime) = Locked::new(u32::MAX);
    let started = tokio::time::Instant::now();
    assert_eq!(runtime.settle_claim(task).await.unwrap_err(), BUSY);
    assert_eq!(started.elapsed(), sqlite::LEASE);
}
