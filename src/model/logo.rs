//! Workspace artwork is portable. A definition can only reference a built-in
//! symbol or contain a small PNG. It cannot cause a file or network lookup.
use base64::{Engine, engine::general_purpose::STANDARD};
use std::io::Cursor;

pub const PRESETS: [&str; 6] = ["gate", "orbit", "layers", "spark", "film", "wave"];
pub const MAX_PNG_BYTES: usize = 96 * 1024;
const PREFIX: &str = "data:image/png;base64,";
const SIZE_ERROR: &str = "Choose a workspace logo up to 96 KiB.";
const INVALID: &str = "Choose a valid PNG for the workspace logo.";

pub fn from_png(bytes: &[u8]) -> Result<String, String> {
    check_png(bytes)?;
    Ok(format!("{PREFIX}{}", STANDARD.encode(bytes)))
}

pub(super) fn validate(value: &str) -> Result<(), String> {
    if value.is_empty() || PRESETS.contains(&value) {
        return Ok(());
    }
    let encoded = value.strip_prefix(PREFIX).ok_or_else(|| {
        format!(
            "Choose a workspace logo ({}) or embed a base64 PNG.",
            PRESETS.join(", ")
        )
    })?;
    if encoded.len() > MAX_PNG_BYTES.div_ceil(3) * 4 {
        return Err(SIZE_ERROR.into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid base64 in workspace logo.")?;
    check_png(&bytes)
}

fn check_png(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_PNG_BYTES {
        return Err(SIZE_ERROR.into());
    }
    let mut decoder =
        png::Decoder::new_with_limits(Cursor::new(bytes), png::Limits { bytes: 1024 * 1024 });
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let info = decoder.read_header_info().map_err(|_| INVALID)?;
    if info.width > 256 || info.height > 256 {
        return Err("Workspace logos must be at most 256 × 256 pixels.".into());
    }
    let mut reader = decoder.read_info().map_err(|_| INVALID)?;
    if reader.info().animation_control.is_some() {
        return Err("Choose a static PNG for the workspace logo.".into());
    }
    // At most 256 × 256 pixels with 16-bit RGBA channels.
    let mut pixels = vec![0; reader.output_buffer_size().ok_or(INVALID)?];
    reader.next_frame(&mut pixels).map_err(|_| INVALID)?;
    reader.finish().map_err(|_| INVALID)?;
    Ok(())
}
