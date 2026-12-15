//! Triggers turn external events and clock ticks into targeted agent tasks.
//! The caller owns workspace isolation, pause checks and durable deduplication.

mod schedule;
mod webhook;
pub(crate) use webhook::has_secret;

use crate::model::Trigger;
pub use schedule::{due, preview};
pub use webhook::{Delivery, receive};

pub fn validate(trigger: &Trigger) -> Result<(), String> {
    match trigger.kind.as_str() {
        "schedule" => {
            if !trigger.task.is_empty() {
                crate::engine::check_text(&trigger.task)?;
            }
            preview(
                &trigger.cron,
                &trigger.timezone,
                chrono::Utc::now().timestamp(),
                1,
            )?;
            Ok(())
        }
        "webhook" | "slack" => webhook::validate(trigger),
        _ => Err("Choose a schedule, webhook or Slack trigger.".into()),
    }
}
