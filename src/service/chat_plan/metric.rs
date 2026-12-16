//! Chat can add reporting widgets. Measurement values come only from actual observations.
use super::{Factory, Workspace, label, short};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Metric {
    factory: String,
    id: String,
    /// Optional canvas annotation ID for referencing a new widget in the same batch.
    #[serde(rename = "widgetId")]
    widget_id: Option<String>,
    label: String,
    display: Option<String>,
    agent: Option<String>,
    operation: Option<String>,
    guidance: Option<String>,
    target: Option<f64>,
}

fn valid_id(id: &str) -> bool {
    (1..=96).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
}

fn annotations(factory: &Factory) -> &[Value] {
    factory.layout["annotations"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

pub(super) fn context(ws: &Workspace) -> Vec<Value> {
    let mut rows = vec![];
    for factory in &ws.factories {
        for w in annotations(factory) {
            if w["type"] != "metric" || !w["metric"].as_str().is_some_and(valid_id) {
                continue;
            }
            let mut row = json!({"factory":factory.id,"id":w["metric"],
                "label":short(w["label"].as_str().unwrap_or_default()),
                "display":short(w["display"].as_str().unwrap_or("counter"))});
            if let Some(id) = w["id"].as_str() {
                row["widgetId"] = json!(short(id));
            }
            if let Some(id) = w["groupId"].as_str().filter(|g| valid_id(g)) {
                row["groupId"] = json!(id);
            }
            if let Some(agent) = w["agentId"].as_str().filter(|a| valid_id(a)) {
                row["agent"] = json!(agent);
                row["operation"] = json!(short(w["operation"].as_str().unwrap_or("record")));
            }
            if w["target"].is_number() {
                row["target"] = w["target"].clone();
            }
            rows.push(row);
        }
    }
    rows
}

// The graph auto-layout starts at x=0. Reserve a column to its left,
// leaving y=0 clear for standalone channels placed later in the proposal.
fn position(factory: &Factory) -> (f64, f64) {
    let widgets = annotations(factory);
    let left = factory.layout["positions"]
        .as_object()
        .into_iter()
        .flat_map(|map| map.values())
        .filter_map(|p| p["x"].as_f64())
        .fold(0., f64::min);
    let x = widgets
        .iter()
        .filter(|w| w["type"] != "metric")
        .filter_map(|w| Some(w["x"].as_f64()? - w["width"].as_f64().unwrap_or_default() / 2.))
        .fold(left, f64::min)
        - 340.;
    let mut y = -270.;
    while widgets.iter().any(|w| {
        w["type"] == "metric"
            && w["x"].as_f64().is_some_and(|px| (px - x).abs() < 320.)
            && w["y"].as_f64().is_some_and(|py| (py - y).abs() < 260.)
    }) {
        y = if y < 0. { -y } else { -y - 270. };
    }
    (x, y)
}

pub(super) fn add(ws: &mut Workspace, metric: Metric) -> Result<String, String> {
    let factory = ws
        .factories
        .iter_mut()
        .find(|f| f.id == metric.factory)
        .ok_or("Choose an existing factory for this metric.")?;
    if !valid_id(&metric.id) {
        return Err(
            "Use 1–96 lowercase letters, digits, underscores or hyphens for the metric ID.".into(),
        );
    }
    let name = label(metric.label)?;
    let display = metric.display.as_deref().unwrap_or("counter");
    match (display, metric.target) {
        ("goal", Some(target)) if target.is_finite() && target > 0. => (),
        ("goal", _) => return Err("A goal needs a positive target.".into()),
        ("counter" | "chart" | "kpi", None) => (),
        _ => return Err("Use counter, chart, kpi or goal. Only goals have a target.".into()),
    }
    let items = annotations(factory);
    let id = if let Some(id) = metric.widget_id {
        if !valid_id(&id) || items.iter().any(|w| w["id"] == id) {
            return Err("Choose an unused widget ID with 1–96 lowercase letters, digits, underscores or hyphens.".into());
        }
        id
    } else {
        let prefix = format!("metric-{}", &metric.id[..metric.id.len().min(76)]);
        let mut id = prefix.clone();
        let mut suffix = 2;
        while items.iter().any(|w| w["id"] == id) {
            id = format!("{prefix}-{suffix}");
            suffix += 1;
        }
        id
    };
    let (x, y) = position(factory);
    let mut widget = json!({"type":"metric","id":id,"x":x,"y":y,"metric":metric.id,"label":name,"display":display});
    if let Some(target) = metric.target {
        widget["target"] = json!(target);
    }
    let mut review = format!("Add {display} {name} ({}) to {}", metric.id, factory.name);
    if let Some(agent) = metric.agent {
        let operation = metric.operation.as_deref().unwrap_or("record");
        widget["agentId"] = json!(agent);
        widget["operation"] = json!(operation);
        review.push_str(&format!(" · {agent} will {operation} on successful runs"));
        if let Some(guidance) = metric.guidance {
            review.push_str(&format!(" · {guidance}"));
            widget["guidance"] = json!(guidance);
        }
    } else if metric.operation.is_some() || metric.guidance.is_some() {
        return Err(
            "Choose an agent to report this metric before specifying an operation or guidance."
                .into(),
        );
    }
    if factory.layout.is_null() {
        factory.layout = json!({});
    }
    let items = factory
        .layout
        .as_object_mut()
        .ok_or("Unsupported factory layout.")?
        .entry("annotations")
        .or_insert(json!([]))
        .as_array_mut()
        .ok_or("Unsupported canvas annotations.")?;
    items.push(widget);
    if let Err(message) = factory.validate_metric_links() {
        factory.layout["annotations"].as_array_mut().unwrap().pop();
        return Err(message);
    }
    Ok(review)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Workspace {
        crate::model::Config::parse(include_bytes!("../../../examples/content/factory.yaml"))
            .unwrap()
            .workspaces
            .remove(0)
    }

    fn request(extra: Value) -> Metric {
        let mut m = json!({"factory":"research","id":"pages","label":"Pages created"});
        m.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(m).unwrap()
    }

    #[test]
    fn linked_metric_is_a_real_reporting_widget_no_sample_required() {
        let mut ws = sample();
        let layout = &mut ws.factories[0].layout;
        layout["private"] = json!("opaque");
        layout["annotations"][0]["id"] = json!("metric-pages");
        let link =
            json!({"agent":"researcher","operation":"increment","guidance":"Only published pages"});
        add(&mut ws, request(link.clone())).unwrap();
        let saved = ws.factories[0].layout.clone();
        assert!(add(&mut ws, request(link)).is_err());
        assert_eq!(ws.factories[0].layout, saved);
        assert_eq!(saved["private"], "opaque");
        assert_eq!(saved["annotations"][1]["id"], "metric-pages-2");
        assert_eq!(
            ws.factories[0].metric_links("researcher")["pages"].operation,
            "increment"
        );
        assert_eq!(
            context(&ws),
            vec![
                json!({"factory":"research","id":"pages","widgetId":"metric-pages-2","label":"Pages created","display":"counter","agent":"researcher","operation":"increment"})
            ]
        );
        add(&mut ws, request(json!({"display":"goal","target":50}))).unwrap();
        let items = annotations(&ws.factories[0]);
        assert_ne!(items[1]["y"], items[2]["y"]);
        assert_eq!(items[2]["target"], 50.);
    }

    #[test]
    fn chat_can_link_a_metric_to_a_moved_agent_without_writing_a_reading() {
        let ws = sample();
        let reply = json!({"answer":"Combine the factories and track scripts.","changes":[
            {"op":"merge_factories","target":"research","sources":["script"]},
            {"op":"add_metric","factory":"research","agent":"writer","label":"Scripts","id":"scripts","operation":"increment"}
        ]});
        let (_, summary, result) = super::super::propose(&ws, &reply.to_string()).unwrap();
        assert_eq!(summary.len(), 2);
        assert_eq!(result.factories.len(), 1);
        assert_eq!(
            result.factories[0].metric_links("writer")["scripts"].operation,
            "increment"
        );
        assert_eq!(
            super::super::context(&result)["metricWidgets"][0]["agent"],
            "writer"
        );
        let mut forged = reply;
        forged["changes"][1]["value"] = json!(19);
        assert!(super::super::propose(&ws, &forged.to_string()).is_err());
    }

    #[test]
    fn rejects_invalid_widgets_and_unrelated_agents() {
        let mut ws = sample();
        for invalid in [
            json!({"id":"Bad ID"}),
            json!({"widgetId":"Bad ID"}),
            json!({"display":"goal"}),
            json!({"display":"goal","target":0}),
            json!({"display":"fake"}),
            json!({"agent":"missing"}),
            json!({"operation":"increment"}),
            json!({"agent":"researcher","operation":"erase"}),
            json!({"agent":"researcher","guidance":"a".repeat(501)}),
        ] {
            assert!(add(&mut ws, request(invalid)).is_err());
        }
        assert!(context(&ws).is_empty());
    }
}
