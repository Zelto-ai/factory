//! Account portraits are never copied into portable definitions or messages.
//! A fresh opaque revision invalidates old links after replacement or removal.
use super::{Auth, Result, random_id, storage};
use crate::model::logo::MAX_PNG_BYTES;
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::io::Cursor;

const PREFIX: &str = "data:image/png;base64,";
const INVALID: &str = "Use a static PNG profile picture up to 256 × 256 pixels and 96 KiB.";

// Decode and re-encode even CLI input to strip text chunks, EXIF, profiles
// and trailing data before another member can download the file.
fn clean_png(value: &str) -> Result<Vec<u8>> {
    let encoded = value.strip_prefix(PREFIX).ok_or(INVALID)?;
    if encoded.len() > MAX_PNG_BYTES.div_ceil(3) * 4 {
        return Err(INVALID.into());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| INVALID)?;
    let mut decoder =
        png::Decoder::new_with_limits(Cursor::new(bytes), png::Limits { bytes: 1024 * 1024 });
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let info = decoder.read_header_info().map_err(|_| INVALID)?;
    if info.width > 256 || info.height > 256 {
        return Err(INVALID.into());
    }
    let mut reader = decoder.read_info().map_err(|_| INVALID)?;
    if reader.info().animation_control.is_some() {
        return Err(INVALID.into());
    }
    let mut pixels = vec![0; reader.output_buffer_size().ok_or(INVALID)?];
    let frame = reader.next_frame(&mut pixels).map_err(|_| INVALID)?;
    reader.finish().map_err(|_| INVALID)?;
    let mut output = vec![];
    let mut encoder = png::Encoder::new(&mut output, frame.width, frame.height);
    encoder.set_color(frame.color_type);
    encoder.set_depth(frame.bit_depth);
    let mut writer = encoder.write_header().map_err(|_| INVALID)?;
    writer
        .write_image_data(&pixels[..frame.buffer_size()])
        .map_err(|_| INVALID)?;
    writer.finish().map_err(|_| INVALID)?;
    if output.len() > MAX_PNG_BYTES {
        return Err(INVALID.into());
    }
    Ok(output)
}

impl Auth {
    pub(crate) fn profile(
        &self,
        id: &str,
        picture: Option<&str>,
        expected_account: Option<&str>,
    ) -> Result<Value> {
        if id == "local" {
            return Err("Sign in to an account to manage your picture.".into());
        }
        if expected_account.is_some_and(|expected| expected != id) {
            return Err("Your account changed. Reopen Factory before saving.".into());
        }
        let png = picture
            .filter(|s| !s.is_empty())
            .map(clean_png)
            .transpose()?;
        self.write(|db| {
            let name: String = db
                .query_row("SELECT name FROM users WHERE id=?1", [id], |r| r.get(0))
                .optional()
                .map_err(storage)?
                .ok_or("Sign in to an account to manage your picture.")?;
            if let Some(data) = png {
                db.execute(
                    "INSERT INTO pictures(user_id,revision,png) VALUES (?1,?2,?3)
                    ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision,png=excluded.png",
                    params![id, random_id(), data],
                )
                .map_err(storage)?;
            } else if picture.is_some() {
                db.execute("DELETE FROM pictures WHERE user_id=?1", [id])
                    .map_err(storage)?;
            }
            let revision: Option<String> = db
                .query_row(
                    "SELECT revision FROM pictures WHERE user_id=?1",
                    [id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(storage)?;
            let mut profile = json!({"id":id,"name":name,"picture":revision});
            if picture.is_none() && revision.is_some() {
                let bytes: Vec<u8> = db
                    .query_row("SELECT png FROM pictures WHERE user_id=?1", [id], |r| {
                        r.get(0)
                    })
                    .map_err(storage)?;
                profile["image"] = json!(format!("{PREFIX}{}", STANDARD.encode(bytes)));
            }
            Ok(profile)
        })
    }

    // One query checks both live memberships and reads the matching revision.
    // The owner belongs to every workspace. Anyone may fetch their own picture.
    pub fn picture(
        &self,
        caller: &str,
        workspace: &str,
        target: &str,
        revision: &str,
    ) -> Result<Option<Vec<u8>>> {
        self.lock()?.query_row(
            "SELECT p.png FROM pictures p
             JOIN users subject ON subject.id=p.user_id JOIN users viewer ON viewer.id=?1
             WHERE p.user_id=?3 AND p.revision=?4 AND (viewer.id=subject.id OR
               ((viewer.owner OR EXISTS(SELECT 1 FROM memberships WHERE workspace=?2 AND user_id=viewer.id))
                AND (subject.owner OR EXISTS(SELECT 1 FROM memberships WHERE workspace=?2 AND user_id=subject.id))))",
            params![caller,workspace,target,revision],|r|r.get(0)
        ).optional().map_err(storage)
    }
}
