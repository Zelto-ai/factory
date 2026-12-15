//! Local file convenience for portable image annotations. MCP and SDK clients
//! pass inline images with the same shape through the normal save contract.
use super::{Action, Cli, Config, Output, Service, display_text};
use base64::{Engine, engine::general_purpose::STANDARD};
use clap::Subcommand;
use serde_json::{Value, json};
use std::{io::Read, path::PathBuf};

#[derive(Subcommand)]
pub enum Image {
    /// List image IDs, placement and alt text without printing image data
    List { factory: String },
    /// Place a local PNG, JPEG or WebP on a canvas. Use a unique ID.
    Add {
        factory: String,
        file: PathBuf,
        #[arg(long)]
        id: String,
        #[arg(long)]
        alt: String,
        #[arg(long, default_value_t = 0, allow_hyphen_values = true)]
        x: i32,
        #[arg(long, default_value_t = 0, allow_hyphen_values = true)]
        y: i32,
        #[arg(long, default_value_t = 320)]
        width: u32,
    },
    /// Adjust the size, position or alt text of an existing image
    Update {
        factory: String,
        id: String,
        #[arg(long)]
        alt: Option<String>,
        #[arg(long, allow_hyphen_values = true)]
        x: Option<i32>,
        #[arg(long, allow_hyphen_values = true)]
        y: Option<i32>,
        #[arg(long)]
        width: Option<u32>,
    },
    /// Remove an image from a canvas
    Remove { factory: String, id: String },
}

fn resize(item: &mut Value, width: u32) -> Result<(), String> {
    let current = item["width"].as_f64().ok_or("Missing image width.")?;
    let height = item["height"].as_f64().ok_or("Missing image height.")?;
    let scaled = (height * f64::from(width) / current).round().max(1.0);
    if !(1..=1600).contains(&width) || scaled > 1600.0 {
        return Err(
            "Display size must be between 1 and 1600 on each side. Choose a smaller --width."
                .into(),
        );
    }
    item["width"] = json!(width);
    item["height"] = json!(scaled as u32);
    Ok(())
}

pub fn execute(cli: &Cli, base: &Config, workspace: &str, command: &Image) -> Output {
    use Image::*;
    let mut config = base.clone();
    let target = match command {
        List { factory }
        | Add { factory, .. }
        | Update { factory, .. }
        | Remove { factory, .. } => factory,
    };
    let layout = &mut config
        .workspaces
        .iter_mut()
        .find(|w| w.id == workspace)
        .ok_or("Unknown workspace.")?
        .factories
        .iter_mut()
        .find(|f| &f.id == target)
        .ok_or("Unknown factory.")?
        .layout;
    if layout.is_null() {
        *layout = json!({})
    }
    let items = layout
        .as_object_mut()
        .ok_or("Expected an object layout.")?
        .entry("annotations")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or("Expected an annotations array.")?;
    let locate = |id: &str| {
        items
            .iter()
            .position(|a| a["id"] == id && a["type"] == "image")
            .ok_or("Unknown image ID.")
    };
    let message = match command {
        List { .. } => {
            let mut lines = vec![];
            let mut rows = vec![];
            for item in items.iter().filter(|a| a["type"] == "image") {
                let mut row = item.clone();
                row.as_object_mut().unwrap().remove("src");
                lines.push(format!(
                    "{}  {} × {}  ({}, {})  {}",
                    display_text(row["id"].as_str().unwrap_or("")),
                    row["width"],
                    row["height"],
                    row["x"],
                    row["y"],
                    display_text(row["alt"].as_str().unwrap_or(""))
                ));
                rows.push(row);
            }
            return Ok((json!({"images":rows}), lines.join("\n")));
        }
        Add {
            file,
            id,
            alt,
            x,
            y,
            width,
            ..
        } => {
            if id.trim().is_empty() || items.iter().any(|a| a["id"] == *id) {
                return Err("Choose an unused annotation ID.".into());
            }
            let mut data = Vec::new();
            std::fs::File::open(file)
                .map_err(|e| e.to_string())?
                .take(512 * 1024 + 1)
                .read_to_end(&mut data)
                .map_err(|e| e.to_string())?;
            let (mime, w, h) = factory::model::image::inspect(&data)?;
            let mut image = json!({"id":id,"type":"image","src":format!("data:{mime};base64,{}",STANDARD.encode(data)),"alt":alt,"width":w,"height":h,"x":x,"y":y});
            resize(&mut image, *width)?;
            items.push(image);
            "Added image."
        }
        Update {
            id,
            x,
            y,
            width,
            alt,
            ..
        } => {
            let i = locate(id)?;
            let item = &mut items[i];
            if let Some(x) = x {
                item["x"] = json!(x)
            }
            if let Some(y) = y {
                item["y"] = json!(y)
            }
            if let Some(alt) = alt {
                item["alt"] = json!(alt)
            }
            if let Some(width) = width {
                resize(item, *width)?
            }
            "Updated image."
        }
        Remove { id, .. } => {
            let i = locate(id)?;
            items.remove(i);
            "Removed image."
        }
    };
    Service::execute_at(
        &cli.config,
        Action::Save {
            base: base.clone(),
            config,
        },
    )?;
    Ok((json!({"ok":true}), message.into()))
}
