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
            approval: true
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
async fn review_survives_restart_and_only_approved_text_fans_out() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boards.sqlite");
    let mut config = fixture();
    let rt = Runtime::open(&path).unwrap();
    let t = rt
        .enqueue(
            &config.workspaces[0],
            "inbox",
            "CSV missing",
            Some("event-1"),
        )
        .unwrap();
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
        .enqueue(
            &config.workspaces[0],
            "inbox",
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
    assert_eq!(answered.status, Status::Review);
    assert_eq!(answered.output, "A draft");
    assert!(
        rt.decide("two", &t.id, "approve", "", answered.version)
            .is_err()
    );
    let rejected = rt
        .decide("one", &t.id, "reject", "Not needed", answered.version)
        .unwrap();
    assert_eq!(rejected.status, Status::Rejected);
    assert_eq!(rejected.history.last().unwrap().text, "Not needed");
    assert!(
        rt.decide("one", &t.id, "retry", "", rejected.version)
            .is_err()
    );
    assert!(!tick(&rt, &c).await);
    assert_eq!(rt.tasks().unwrap().len(), 1);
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
    assert_eq!(rt.task("one", &first.id).unwrap().status, Status::Review);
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
        assert_eq!(task.status, Status::Review);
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

#[tokio::test]
async fn a_partial_handoff_rolls_back_both_children_and_parent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("boards.sqlite");
    let c = fixture();
    let rt = Runtime::open(&path).unwrap();
    let t = rt.enqueue(&c.workspaces[0], "inbox", "A", None).unwrap();
    assert!(tick(&rt, &c).await);
    let draft = rt.task("one", &t.id).unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TRIGGER reject_archive BEFORE INSERT ON factory_tasks
         WHEN NEW.board='archive' BEGIN SELECT RAISE(ABORT, 'injected failure'); END;",
    )
    .unwrap();
    assert!(
        rt.decide("one", &t.id, "approve", "", draft.version)
            .is_err()
    );
    assert_eq!(rt.tasks().unwrap().len(), 1);
    assert_eq!(rt.task("one", &t.id).unwrap().status, Status::Review);
    db.execute_batch("DROP TRIGGER reject_archive;").unwrap();
    rt.decide("one", &t.id, "approve", "", draft.version)
        .unwrap();
    assert_eq!(rt.tasks().unwrap().len(), 3);
    let mut stale = draft;
    stale.decide("approve", "late edit").unwrap();
    assert!(rt.boards.settle(stale).is_err());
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
