//! Removing a worker never deletes a workspace channel or task history.
use super::{Service, Workspace};
use crate::auth::User;
use serde_json::{Value, json};

pub(super) fn remove(
    ws: &mut Workspace,
    factory: &str,
    agent: &str,
    detach_boards: bool,
) -> Result<Vec<String>, String> {
    let f = ws
        .factories
        .iter_mut()
        .find(|f| f.id == factory)
        .ok_or("Unknown factory.")?;
    let index = f
        .agents
        .iter()
        .position(|a| a.id == agent)
        .ok_or("Agent not found in this factory.")?;
    let removed = f.agents.remove(index);
    let mut detached = Vec::new();
    for (field, key) in [
        ("positions", format!("agent:{agent}")),
        ("agentAvatars", agent.into()),
    ] {
        if let Some(map) = f.layout.get_mut(field).and_then(Value::as_object_mut) {
            map.remove(&key);
        }
    }
    if let Some(items) = f
        .layout
        .get_mut("annotations")
        .and_then(Value::as_array_mut)
    {
        for item in items
            .iter_mut()
            .filter(|a| a["type"] == "metric" && a["agentId"] == agent)
        {
            if let Some(map) = item.as_object_mut() {
                for key in ["agentId", "operation", "guidance"] {
                    map.remove(key);
                }
            }
        }
    }
    for id in removed.watches.into_iter().chain(removed.outputs) {
        if f.agents
            .iter()
            .any(|a| a.watches.contains(&id) || a.outputs.contains(&id))
            || detached.contains(&id)
        {
            continue;
        }
        let key = format!("board:{id}");
        if detach_boards {
            if let Some(map) = f.layout.get_mut("positions").and_then(Value::as_object_mut) {
                map.remove(&key);
            }
            detached.push(id);
        } else {
            // Auto-placed channels disappear with their last edge unless pinned.
            if f.layout.is_null() {
                f.layout = json!({});
            }
            let map = f
                .layout
                .as_object_mut()
                .ok_or("Unsupported canvas layout.")?
                .entry("positions")
                .or_insert(json!({}))
                .as_object_mut()
                .ok_or("Unsupported canvas positions.")?;
            if !map.contains_key(&key) {
                let x = map
                    .values()
                    .filter_map(|p| p["x"].as_f64())
                    .fold(0f64, f64::min)
                    - 330.;
                map.insert(key, json!({"x":x,"y":0}));
            }
        }
    }
    Ok(detached)
}

impl Service {
    pub(super) fn remove_agent(
        &self,
        user: Option<&User>,
        workspace: &str,
        factory: &str,
        agent: &str,
        detach_boards: bool,
    ) -> Result<Value, String> {
        let base = self.config()?;
        let mut config = base.clone();
        let ws = config
            .workspaces
            .iter_mut()
            .find(|w| w.id == workspace)
            .ok_or("Unknown workspace.")?;
        let detached = remove(ws, factory, agent, detach_boards)?;
        if let Some(user) = user {
            super::access::check_edit(user, base.workspace(workspace)?, ws)?;
        }
        self.save(base, config)?;
        Ok(json!({"removed":agent,"detached":detached}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::service::{Action, chat_plan};

    #[test]
    fn chat_and_command_preserve_shared_channels_metrics_and_unknown_data() {
        let mut ws = crate::model::Config::parse(include_bytes!("../../factory.yaml"))
            .unwrap()
            .workspaces
            .remove(0);
        let f = &mut ws.factories[0];
        let mut second = f.agents[0].clone();
        second.id = "peer".into();
        second.watches.clear();
        second.triggers.clear();
        f.agents.push(second);
        f.agents[0].provider = "custom".into();
        f.layout["future"] = json!({"unknown":123});
        f.layout["agentAvatars"] = json!({"writer":{"icon":"gable"},"peer":{"color":"mint"}});
        f.layout["annotations"] = json!([{"type":"metric","metric":"total","id":"m","agentId":"writer","operation":"record","guidance":"Count drafts","future":1}]);
        let raw = json!({"answer":"Remove the writer.","changes":[{"op":"remove_agent","factory":"support","id":"writer","detach_boards":true}]});
        let (_, summary, preview) = chat_plan::propose(&ws, &raw.to_string()).unwrap();
        assert!(summary[0].contains("Support inbox"));
        let mut expected = ws.clone();
        assert_eq!(
            remove(&mut expected, "support", "writer", true).unwrap(),
            ["inbox"]
        );
        assert_eq!(json!(preview), json!(expected));
        assert_eq!(json!(preview.boards), json!(ws.boards));
        let layout = &preview.factories[0].layout;
        assert_eq!(layout["future"]["unknown"], 123);
        assert!(layout["positions"]["board:inbox"].is_null());
        assert!(layout["positions"]["board:specs"].is_object());
        assert_eq!(layout["agentAvatars"], json!({"peer":{"color":"mint"}}));
        assert_eq!(
            layout["annotations"][0],
            json!({"type":"metric","metric":"total","id":"m","future":1})
        );
        assert!(chat_plan::propose(&preview, &raw.to_string()).is_err());
    }

    #[test]
    fn assigned_work_prevents_removal_through_both_command_and_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("factory.yaml");
        std::fs::write(&path, include_bytes!("../../factory.yaml")).unwrap();
        let svc = Service::open(&path).unwrap();
        let base = svc.config().unwrap();
        let mut config = base.clone();
        remove(&mut config.workspaces[0], "support", "writer", false).unwrap();
        let db = rusqlite::Connection::open(svc.directory.join("tasks.sqlite3")).unwrap();
        let task = json!({"id":"one","workspace":"studio","factory":"support","board":"","agent":"writer","status":"queued","version":1});
        db.execute(
            "INSERT INTO factory_tasks(data) VALUES(?1)",
            [task.to_string()],
        )
        .unwrap();
        let action = || Action::RemoveAgent {
            workspace: "studio".into(),
            factory: "support".into(),
            agent: "writer".into(),
            detach_boards: false,
        };
        assert!(
            svc.execute(action())
                .unwrap_err()
                .contains("Finish assigned work")
        );
        assert!(
            svc.execute(Action::Save {
                base: base.clone(),
                config
            })
            .is_err()
        );
        assert_eq!(json!(svc.config().unwrap()), json!(base));
        db.execute(
            "UPDATE factory_tasks SET data=json_set(data,'$.status','completed')",
            [],
        )
        .unwrap();
        assert_eq!(svc.execute(action()).unwrap()["removed"], "writer");
        assert!(Service::open(&path).unwrap().execute(action()).is_err());
    }
}
