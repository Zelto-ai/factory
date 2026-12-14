use super::*;

fn example() -> Workspace {
    serde_json::from_value(serde_json::json!({"pipelines": [
        {"id":"release-notes", "name":"Release notes", "steps":[
            {"name":"Collect","kind":"template","template":"Changes {{input}}"},
            {"name":"Draft","kind":"agent","session":"manual","prompt":"Write"},
            {"name":"Check","kind":"review","prompt":"Approve?"},
            {"name":"Next","kind":"handoff","target":"distribution"}
        ]},
        {"id":"distribution","name":"Distribution","steps":[
            {"name":"Format","kind":"template","template":"Subject {{input}}"},
            {"name":"Check","kind":"review","prompt":"Approve?"}
        ]},
        {"id":"issue-triage","name":"Issue triage","steps":[
            {"name":"Classify","kind":"agent","session":"manual","prompt":"Sort"},
            {"name":"Check","kind":"review","prompt":"Approve?"}
        ]}
    ]}))
    .unwrap()
}

fn run(workspace: &Workspace, id: &str) -> Run {
    Run {
        id: "1".into(),
        started: 0,
        input: "Add search".into(),
        plan: workspace.plan(id).unwrap(),
        outputs: vec![],
        rejected: false,
        failure: None,
    }
}

#[tokio::test]
async fn review_survives_reload_and_passes_edited_text_to_the_next_pipeline() {
    let mut workspace = example();
    let mut r = run(&workspace, "release-notes");
    let sessions = Sessions::new();
    r.advance(&sessions).await.unwrap();
    assert_eq!(r.outputs.len(), 1);
    assert!(r.component().contains("Add search"));
    assert!(r.decide(1, Decision::Approve, "skip".into()).is_err());
    r.decide(1, Decision::Reply, "draft".into()).unwrap();
    r.advance(&sessions).await.unwrap();
    assert_eq!(r.outputs.len(), 2);
    workspace.pipelines.clear();
    let mut restored: Run = serde_json::from_str(&serde_json::to_string(&r).unwrap()).unwrap();
    assert!(restored.decide(1, Decision::Reply, "stale".into()).is_err());
    restored
        .decide(2, Decision::Approve, "edited".into())
        .unwrap();
    restored.advance(&sessions).await.unwrap();
    assert_eq!(restored.current().unwrap().pipeline, "Distribution");
    assert!(restored.component().contains("edited"));
    assert!(!restored.component().contains("draft"));
    restored
        .decide(5, Decision::Approve, "done".into())
        .unwrap();
    assert!(restored.current().is_none());
    assert_eq!(restored.component(), "done");
}

#[tokio::test]
async fn rejection_stops_execution_permanently() {
    let mut r = run(&example(), "distribution");
    r.advance(&Sessions::new()).await.unwrap();
    r.decide(1, Decision::Reject, String::new()).unwrap();
    assert!(r.decide(1, Decision::Approve, "changed".into()).is_err());
    assert!(r.current().is_none());
    assert!(r.rejected);
}

#[test]
fn rejects_missing_targets_cycles_and_unreachable_steps() {
    let mut w = example();
    let link = w.pipelines[0].steps.last().unwrap().clone();
    w.pipelines[1].steps.push(link.clone());
    assert!(w.validate().is_err());
    w.pipelines[1].steps.pop();
    w.pipelines[0].steps.push(link);
    assert!(w.validate().is_err());
    w.pipelines[0].steps.pop();
    w.pipelines.remove(1);
    assert!(w.validate().is_err());
}

#[tokio::test]
async fn limits_component_expansion() {
    let mut r = run(&example(), "distribution");
    r.input = "x".repeat(LIMIT);
    assert!(r.advance(&Sessions::new()).await.is_err());
    assert!(r.outputs.is_empty());
    assert!(check_text("  ").is_err());
}

#[tokio::test]
async fn unknown_sessions_fail_closed() {
    let mut w = example();
    w.pipelines[2].steps[0].action = Action::Agent {
        session: "missing".into(),
        prompt: "test".into(),
    };
    let mut r = run(&w, "issue-triage");
    assert!(r.advance(&Sessions::new()).await.is_err());
    assert!(r.outputs.is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn command_receives_text_on_stdin_and_exits_before_review() {
    let mut w = example();
    w.pipelines[2].steps[0].action = Action::Agent {
        session: "echo".into(),
        prompt: "test".into(),
    };
    let mut r = run(&w, "issue-triage");
    let sessions = Sessions::from([("echo".to_string(), vec!["cat".to_string()])]);
    r.advance(&sessions).await.unwrap();
    assert_eq!(r.component(), "test\n\nAdd search\n");
    assert!(matches!(
        r.current().unwrap().step.action,
        Action::Review { .. }
    ));
}
