//! One definition compiler for the visual builder, Chat and programmatic edits.
pub(crate) mod agents;
pub(crate) mod canvas;
pub(crate) mod templates;
use super::{Service, Workspace, chat_plan};
use crate::auth::User;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub(super) fn guides() -> String {
    format!("{}\n{}\n{}", agents::GUIDE, canvas::GUIDE, templates::GUIDE)
}
pub(super) fn context(ws: &Workspace) -> Value {
    json!({"templates":templates::context(ws),"agents":agents::context(ws),"canvas":canvas::context(ws)})
}
impl Service {
    pub(super) fn design(
        &self,
        user: Option<&User>,
        workspace: &str,
        edits: Vec<Value>,
        revision: Option<String>,
    ) -> Result<Value, String> {
        let base = self.config()?;
        let ws = base.workspace(workspace)?;
        if edits.is_empty() {
            if revision.is_some() {
                return Err("Supply edits to apply a revision.".into());
            }
            return Ok(json!({"schema":chat_plan::edit_schema(),"unixTime":super::now()}));
        }
        let raw = json!({"answer":"Preview workspace edits","changes":edits}).to_string();
        let (_, summary, next) = chat_plan::reviewed(ws, &raw)?;
        if let Some(actor) = user {
            super::access::check_edit(actor, ws, &next)?;
        }
        let digest = hex::encode(Sha256::digest(
            json!([ws, edits, next]).to_string().as_bytes(),
        ));
        if let Some(token) = revision {
            if token != digest {
                return Err(
                    "The workspace or edits changed. Preview again before applying.".into(),
                );
            }
            let mut cfg = base.clone();
            *cfg.workspaces
                .iter_mut()
                .find(|w| w.id == workspace)
                .unwrap() = next;
            self.save_checked(base, cfg, Some(workspace))?;
            Ok(json!({"applied":true,"changes":summary}))
        } else {
            Ok(json!({"applied":false,"revision":digest,"changes":summary,"preview":next}))
        }
    }
}
