use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
const LIMIT: usize = 512 * 1024;
pub fn inspect(bytes: &[u8]) -> Result<(&'static str, usize, usize), String> {
    if bytes.len() > LIMIT {
        return Err("Canvas images must be at most 512 KiB. Resize the file or use the editor to compress it.".into());
    }
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else {
        return Err("Use a PNG, JPEG or WebP image.".into());
    };
    let size = imagesize::blob_size(bytes).map_err(|_| "Unable to read image dimensions.")?;
    if !(1..=1600).contains(&size.width) || !(1..=1600).contains(&size.height) {
        return Err("Canvas images must be at most 1600 pixels on each side.".into());
    }
    Ok((mime, size.width, size.height))
}
pub fn validate(layout: &Value) -> Result<(), String> {
    let Some(items) = layout["annotations"].as_array() else {
        return Ok(());
    };
    for item in items.iter().filter(|a| a["type"] == "image") {
        let invalid =
            "An image needs a unique ID, coordinates, alt text and dimensions from 1 to 1600.";
        let id = item["id"].as_str().ok_or(invalid)?;
        if id.trim().is_empty()
            || items.iter().filter(|a| a["id"] == id).count() != 1
            || !item["x"].is_number()
            || !item["y"].is_number()
            || item["alt"].as_str().is_none_or(|s| s.chars().count() > 500)
            || ["width", "height"]
                .iter()
                .any(|k| !(1..=1600).contains(&item[k].as_u64().unwrap_or(0)))
        {
            return Err(invalid.into());
        }
        let (header, data) = item["src"]
            .as_str()
            .and_then(|s| s.split_once(','))
            .ok_or("Use an inline canvas image.")?;
        if data.len() > LIMIT.div_ceil(3) * 4 {
            return Err("Canvas image exceeds 512 KiB.".into());
        }
        let bytes = STANDARD
            .decode(data)
            .map_err(|_| "Invalid image encoding.")?;
        let (mime, _, _) = inspect(&bytes)?;
        if header != format!("data:{mime};base64") {
            return Err("Image content and media type must match.".into());
        }
    }
    Ok(())
}
