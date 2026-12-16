//! Appearance defaults for new agents only. Existing definitions render as saved.
use crate::model::{Config, Factory};
use rand::seq::IteratorRandom;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

// Preset order must match the SDK.
const FACES: [&str; 8] = [
    "gable", "shift", "ridge", "pip", "forge", "bud", "scout", "tuck",
];
const COLORS: [&str; 7] = [
    "#86f8cf", "#8ccaff", "#c0acff", "#ffa6d8", "#ff9c88", "#ffd378", "#c4ee85",
];

const SIZE: usize = FACES.len() * COLORS.len();

struct Palette {
    used: [bool; SIZE],
    counts: [usize; FACES.len()],
}

impl Palette {
    fn new() -> Self {
        Self {
            used: [false; SIZE],
            counts: [0; FACES.len()],
        }
    }

    fn reserve(&mut self, entry: &Value) {
        let face = FACES.iter().position(|f| entry["icon"] == *f).unwrap_or(0);
        self.counts[face] += 1;
        let color = entry["color"].as_str().unwrap_or_default();
        if let Some(index) = COLORS.iter().position(|c| color.eq_ignore_ascii_case(c)) {
            self.used[face * COLORS.len() + index] = true;
        } else if color.len() != 7
            || !color.starts_with('#')
            || !color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        {
            // A valid custom color consumes no preset. Malformed colors render mint.
            self.used[face * COLORS.len()] = true;
        }
    }

    fn choices(&self) -> impl Iterator<Item = usize> + '_ {
        let full = self.used.iter().all(|used| *used);
        (0..SIZE).filter(move |&i| full || !self.used[i])
    }

    fn random(&self) -> usize {
        // Spread the characters evenly, even for agents created in one batch.
        let count = self
            .choices()
            .map(|i| self.counts[i / COLORS.len()])
            .min()
            .unwrap();
        self.choices()
            .filter(|i| self.counts[i / COLORS.len()] == count)
            .choose(&mut rand::thread_rng())
            .unwrap()
    }
}

fn write(entry: &mut serde_json::Map<String, Value>, i: usize) {
    entry.insert("icon".into(), json!(FACES[i / COLORS.len()]));
    entry.insert("color".into(), json!(COLORS[i % COLORS.len()]));
}

// Hash only stable IDs so rebuilding a chat proposal matches its preview and SDK.
pub(super) fn assign_avatar(
    workspace: &str,
    factory: &mut Factory,
    agent: &str,
) -> Result<(), String> {
    const INVALID: &str = "Expected an object for agent appearance. Check the factory layout.";
    if factory.layout.is_null() {
        factory.layout = json!({});
    }
    let avatars = factory
        .layout
        .as_object_mut()
        .ok_or(INVALID)?
        .entry("agentAvatars")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or(INVALID)?;
    let mut palette = Palette::new();
    for existing in &factory.agents {
        palette.reserve(avatars.get(&existing.id).unwrap_or(&Value::Null));
    }
    let hash = format!("{workspace}\0{}\0{agent}", factory.id)
        .bytes()
        .fold(0x811c9dc5_u32, |h, b| {
            (h ^ u32::from(b)).wrapping_mul(0x01000193)
        });
    let choices: Vec<_> = palette.choices().collect();
    let i = choices[hash as usize % choices.len()];
    let entry = avatars
        .entry(agent)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or(INVALID)?;
    write(entry, i);
    Ok(())
}

pub(super) fn assign_new(base: &Config, config: &mut Config) {
    let previous: HashMap<_, HashSet<_>> = base
        .workspaces
        .iter()
        .map(|ws| {
            (
                ws.id.as_str(),
                ws.factories
                    .iter()
                    .flat_map(|f| f.agents.iter().map(|a| a.id.as_str()))
                    .collect(),
            )
        })
        .collect();
    for ws in &mut config.workspaces {
        let existing = previous.get(ws.id.as_str());
        for factory in &mut ws.factories {
            let mut palette = Palette::new();
            let mut pending = Vec::new();
            // Reserve explicit choices first, even if they come last in the file.
            for agent in &factory.agents {
                let entry = factory
                    .layout
                    .get("agentAvatars")
                    .and_then(|map| map.get(&agent.id));
                let unspecified = entry.is_none_or(|v| {
                    v.is_object() && v.get("icon").is_none() && v.get("color").is_none()
                });
                if unspecified && !existing.is_some_and(|ids| ids.contains(agent.id.as_str())) {
                    pending.push(&agent.id);
                } else {
                    palette.reserve(entry.unwrap_or(&Value::Null));
                }
            }
            if pending.is_empty() {
                continue;
            }
            if factory.layout.is_null() {
                factory.layout = json!({});
            }
            // Opaque future layouts must survive saves unchanged.
            let Some(layout) = factory.layout.as_object_mut() else {
                continue;
            };
            let Some(avatars) = layout
                .entry("agentAvatars")
                .or_insert_with(|| json!({}))
                .as_object_mut()
            else {
                continue;
            };
            for id in pending {
                let entry = avatars.entry(id).or_insert_with(|| json!({}));
                if let Some(fields) = entry.as_object_mut() {
                    write(fields, palette.random());
                    palette.reserve(entry);
                }
            }
        }
    }
}
