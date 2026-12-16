//! Consolidation moves the original agents. It never reconstructs a provider,
//! trigger, board or credential from the model's reply.
use crate::model::{Factory, Workspace};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

pub(super) fn merge(
    ws: &mut Workspace,
    target: &str,
    sources: &[String],
) -> Result<String, String> {
    let ids: HashSet<_> = sources.iter().map(String::as_str).collect();
    if ids.is_empty() || ids.len() != sources.len() || ids.contains(target) {
        return Err("Choose distinct source factories and a separate destination.".into());
    }
    let dest = ws
        .factories
        .iter()
        .position(|f| f.id == target)
        .ok_or("Unknown destination factory.")?;
    let incoming: Vec<_> = ws
        .factories
        .iter()
        .filter(|f| ids.contains(f.id.as_str()))
        .collect();
    if incoming.len() != ids.len() {
        return Err("Unknown source factory.".into());
    }
    let mut merged = ws.factories[dest].clone();
    // Keep the order of agents, including competing watchers.
    merged.agents = ws
        .factories
        .iter()
        .filter(|f| f.id == target || ids.contains(f.id.as_str()))
        .flat_map(|f| f.agents.iter().cloned())
        .collect();
    let moved = merged.agents.len() - ws.factories[dest].agents.len();
    let mut layout = Map::new();
    for factory in std::iter::once(&ws.factories[dest]).chain(incoming) {
        append_layout(&mut layout, &factory.layout)?;
    }
    place_remaining(&mut layout, &merged)?;
    merged.layout = Value::Object(layout);
    let summary = format!(
        "Move {moved} agents and their canvases into {} ({target}) and remove the source factories ({})",
        merged.name,
        sources.join(", ")
    );
    ws.factories[dest] = merged;
    ws.factories.retain(|f| !ids.contains(f.id.as_str()));
    Ok(summary)
}

const CONFLICT: &str =
    "Conflicting canvas data. Resolve the layout conflict before merging factories.";

fn preserve(dest: &mut Map<String, Value>, key: String, value: Value) -> Result<(), String> {
    match dest.get_mut(&key) {
        None => {
            dest.insert(key, value);
        }
        Some(old) if *old == value => (),
        Some(old) => {
            let (Some(map), Value::Object(other)) = (old.as_object_mut(), value) else {
                return Err(CONFLICT.into());
            };
            for (k, v) in other {
                preserve(map, k, v)?;
            }
        }
    }
    Ok(())
}

fn bounds(layout: &Map<String, Value>) -> Option<(f64, f64)> {
    let positions = layout
        .get("positions")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(Map::values);
    let items = ["annotations", "comments"].into_iter().flat_map(|key| {
        layout
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
    });
    positions
        .chain(items)
        .filter(|v| !v["target"].is_string())
        .filter_map(|v| {
            let y = v["y"].as_f64()?;
            let height = v["points"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|p| p[1].as_f64())
                .fold(v["height"].as_f64().unwrap_or_default(), f64::max);
            Some((y, y + height))
        })
        .reduce(|a, b| (a.0.min(b.0), a.1.max(b.1)))
}

fn shift(item: &mut Value, dy: f64) {
    if dy != 0.
        && let Some(y) = item["y"].as_f64()
    {
        item["y"] = json!(y + dy);
    }
}

fn append_layout(dest: &mut Map<String, Value>, source: &Value) -> Result<(), String> {
    if source.is_null() {
        return Ok(());
    }
    let source = source.as_object().ok_or(CONFLICT)?;
    let dy = match (bounds(dest), bounds(source)) {
        (Some((_, bottom)), Some((top, _))) => bottom + 330. - top,
        _ => 0.,
    };
    for (key, value) in source {
        match key.as_str() {
            "positions" => {
                let positions = dest
                    .entry(key)
                    .or_insert(json!({}))
                    .as_object_mut()
                    .ok_or(CONFLICT)?;
                for (id, mut point) in value.as_object().ok_or(CONFLICT)?.clone() {
                    if id.starts_with("board:")
                        && let Some(existing) = positions.get_mut(&id)
                    {
                        // Shared channels have a single node. Keep the first location
                        // and any additional metadata from the other placements.
                        let map = existing.as_object_mut().ok_or(CONFLICT)?;
                        for (k, v) in point.as_object().ok_or(CONFLICT)? {
                            if k != "x" && k != "y" {
                                preserve(map, k.clone(), v.clone())?;
                            }
                        }
                    } else {
                        shift(&mut point, dy);
                        preserve(positions, id, point)?;
                    }
                }
            }
            "annotations" | "comments" => (),
            _ => preserve(dest, key.clone(), value.clone())?,
        }
    }
    // Widget and comment IDs are canvas-local. Remap only colliding IDs,
    // leaving workspace metric IDs and agent links unchanged.
    let mut anchors = HashMap::new();
    for key in ["annotations", "comments"] {
        let Some(value) = source.get(key) else {
            continue;
        };
        let items = dest
            .entry(key)
            .or_insert(json!([]))
            .as_array_mut()
            .ok_or(CONFLICT)?;
        let mut seen: HashSet<_> = items
            .iter()
            .filter_map(|v| v["id"].as_str().map(str::to_owned))
            .collect();
        let mut local = HashSet::new();
        let mut seq = 0;
        let incoming = value.as_array().ok_or(CONFLICT)?;
        let mut groups = HashMap::new();
        if key == "annotations" {
            // A card ID scopes several widgets to a single canvas. Reserve the
            // whole incoming namespace before picking a new ID for a collision.
            let existing: HashSet<_> = items
                .iter()
                .filter(|it| it["type"] == "metric")
                .filter_map(|it| it["groupId"].as_str().map(str::to_owned))
                .collect();
            let mut reserved = existing.clone();
            let names = incoming
                .iter()
                .filter(|it| it["type"] == "metric")
                .filter_map(|it| it["groupId"].as_str());
            reserved.extend(names.clone().map(str::to_owned));
            let mut n = 0;
            for name in names {
                if existing.contains(name) && !groups.contains_key(name) {
                    loop {
                        n += 1;
                        let id = format!("merged-group-{n}");
                        if reserved.insert(id.clone()) {
                            groups.insert(name, id);
                            break;
                        }
                    }
                }
            }
        }
        for original in incoming {
            let mut item = original.clone();
            if item["type"] == "metric"
                && let Some(replacement) =
                    original["groupId"].as_str().and_then(|id| groups.get(id))
            {
                item["groupId"] = json!(replacement);
            }
            if let Some(id) = original["id"].as_str() {
                if !local.insert(id) {
                    return Err(
                        "Duplicate IDs in a single canvas. Resolve the conflict before merging."
                            .into(),
                    );
                }
                if !seen.insert(id.to_owned()) {
                    loop {
                        seq += 1;
                        let replacement = format!("merged-{seq}");
                        if seen.insert(replacement.clone()) {
                            if key == "annotations" {
                                anchors.insert(
                                    format!("annotation:{id}"),
                                    format!("annotation:{replacement}"),
                                );
                            }
                            item["id"] = json!(replacement);
                            break;
                        }
                    }
                }
            }
            // Anchored comments use offsets relative to their node.
            if key == "comments"
                && let Some(target) = original["target"].as_str()
            {
                if let Some(updated) = anchors.get(target) {
                    item["target"] = json!(updated);
                }
            } else {
                shift(&mut item, dy);
            }
            items.push(item);
        }
    }
    Ok(())
}

// With no pinned objects the canvas arranges the whole graph automatically.
// Otherwise, new automatic positions could land on top of saved objects.
// Put unplaced agents and their channels together below the pinned groups.
fn place_remaining(layout: &mut Map<String, Value>, factory: &Factory) -> Result<(), String> {
    let Some((_, bottom)) = bounds(layout) else {
        return Ok(());
    };
    let positions = layout
        .entry("positions")
        .or_insert(json!({}))
        .as_object_mut()
        .ok_or(CONFLICT)?;
    let mut y = bottom + 330.;
    for agent in &factory.agents {
        let mut rows = 0;
        for (x, keys) in [
            (
                -330,
                agent
                    .watches
                    .iter()
                    .map(|id| format!("board:{id}"))
                    .collect(),
            ),
            (0, vec![format!("agent:{}", agent.id)]),
            (
                330,
                agent
                    .outputs
                    .iter()
                    .map(|id| format!("board:{id}"))
                    .collect(),
            ),
        ] {
            let mut row = 0;
            for key in keys {
                if let serde_json::map::Entry::Vacant(slot) = positions.entry(key) {
                    slot.insert(json!({"x":x,"y":y+250.*f64::from(row)}));
                    row += 1;
                }
            }
            rows = rows.max(row);
        }
        y += 250. * f64::from(rows);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Config;

    fn sample() -> Workspace {
        Config::parse(include_bytes!("../../../examples/content/factory.yaml"))
            .unwrap()
            .workspaces
            .remove(0)
    }

    #[test]
    fn consolidates_without_recreating_agents_or_channels() {
        let mut ws = sample();
        ws.factories[0].agents[0].provider = "t3".into();
        let agents = serde_json::to_value(
            ws.factories
                .iter()
                .flat_map(|f| &f.agents)
                .collect::<Vec<_>>(),
        )
        .unwrap();
        let boards = serde_json::to_value(&ws.boards).unwrap();
        let research = &mut ws.factories[0].layout;
        research["annotations"].as_array_mut().unwrap().push(json!({"type":"metric","id":"widget","metric":"pages","agentId":"researcher","x":10,"y":330,"target":15}));
        research["agentAvatars"] = json!({"researcher":{"icon":"shift","extra":42}});
        research["positions"]["board:briefs"]["custom"] = json!("keep");
        research["comments"] =
            json!([{"id":"a","target":"annotation:widget","x":2,"y":3},{"id":"b","x":2,"y":330}]);
        research["unknown"] = json!({"private":1});
        ws.factories[1].layout["unknown"] = json!({"other":2});
        merge(&mut ws, "script", &["research".into()]).unwrap();
        assert_eq!(ws.factories.len(), 1);
        let f = &ws.factories[0];
        assert_eq!(f.id, "script");
        assert_eq!(serde_json::to_value(&f.agents).unwrap(), agents);
        assert_eq!(serde_json::to_value(&ws.boards).unwrap(), boards);
        assert_eq!(
            f.layout["positions"]["board:briefs"],
            json!({"x":0,"y":0,"custom":"keep"})
        );
        assert!(
            f.layout["positions"]["agent:researcher"]["y"]
                .as_f64()
                .unwrap()
                > 250.
        );
        assert_eq!(f.layout["unknown"], json!({"private":1,"other":2}));
        assert_eq!(f.layout["agentAvatars"]["researcher"]["extra"], 42);
        assert_eq!(f.layout["comments"][0]["y"], 3);
        let widget = &f.layout["annotations"][2];
        assert_eq!(widget["agentId"], "researcher");
        assert_eq!(widget["y"], f.layout["comments"][1]["y"]);
        assert!(widget["y"].as_f64().unwrap() > 330.);
    }

    #[test]
    fn canvas_local_collisions_keep_comments_anchored() {
        let mut ws = sample();
        for factory in &mut ws.factories {
            factory.layout["annotations"][0]["id"] = json!("shared");
            factory.layout["comments"] =
                json!([{"id":"pin","target":"annotation:shared","x":5,"y":7}]);
        }
        merge(&mut ws, "research", &["script".into()]).unwrap();
        let layout = &ws.factories[0].layout;
        let id = layout["annotations"][1]["id"].as_str().unwrap();
        assert_ne!(id, "shared");
        assert_ne!(layout["comments"][1]["id"], "pin");
        assert_eq!(layout["comments"][1]["target"], format!("annotation:{id}"));
        assert_eq!(layout["comments"][1]["y"], 7);
    }

    #[test]
    fn merging_preserves_independent_metric_cards_with_matching_group_ids() {
        let mut ws = sample();
        for factory in &mut ws.factories {
            factory.layout["annotations"] = json!([
                {"id":"a","type":"metric","metric":"pages","groupId":"scorecard","x":0,"y":0},
                {"id":"b","type":"metric","metric":"clicks","groupId":"scorecard","x":0,"y":100}
            ]);
        }
        merge(&mut ws, "research", &["script".into()]).unwrap();
        let items = &ws.factories[0].layout["annotations"];
        assert_eq!(items[0]["groupId"], "scorecard");
        assert_eq!(items[1]["groupId"], "scorecard");
        assert_ne!(items[2]["groupId"], "scorecard");
        assert_eq!(items[2]["groupId"], items[3]["groupId"]);
        assert_eq!(items[2]["metric"], "pages");
    }

    #[test]
    fn mixed_automatic_and_pinned_nodes_do_not_collide() {
        let mut ws = sample();
        ws.factories[1].layout = Value::Null;
        merge(&mut ws, "research", &["script".into()]).unwrap();
        let positions = &ws.factories[0].layout["positions"];
        assert!(positions["agent:writer"]["y"].as_f64().unwrap() > 0.);
        assert_eq!(
            positions["agent:writer"]["y"],
            positions["board:recording"]["y"]
        );
    }

    #[test]
    fn invalid_sources_and_metadata_conflicts_are_atomic() {
        let mut ws = sample();
        ws.factories[0].layout["custom"] = json!(1);
        ws.factories[1].layout["custom"] = json!(2);
        let before = serde_json::to_value(&ws).unwrap();
        for sources in [
            vec![],
            vec!["research"],
            vec!["script", "script"],
            vec!["absent"],
            vec!["script"],
        ] {
            assert!(
                merge(
                    &mut ws,
                    "research",
                    &sources.into_iter().map(String::from).collect::<Vec<_>>()
                )
                .is_err()
            );
            assert_eq!(serde_json::to_value(&ws).unwrap(), before);
        }
    }
}
