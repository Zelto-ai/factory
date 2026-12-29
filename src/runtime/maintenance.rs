//! An issue delivery produces a review card and one serial work item in the
//! same transaction. Only the matching repair can retire its sibling card.
use super::{
    Status, Task,
    sqlite::{insert, read, settle_row},
};
use rusqlite::{Connection, params};

pub(super) fn issue(text: &str) -> Option<&str> {
    let pair = text.lines().next()?.strip_prefix("SENTRY ")?;
    let (key, num) = pair.split_once(' ')?;
    (key.len() <= 64
        && key.contains('-')
        && key.split('-').all(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        })
        && !num.starts_with('0')
        && num.parse::<u64>().is_ok()
        && num.bytes().all(|c| c.is_ascii_digit()))
    .then_some(pair)
}

impl Task {
    fn detector(&self) -> bool {
        self.maintenance && self.agent == format!("{}-sentry", self.factory)
    }
    pub(super) fn repair(&self) -> bool {
        self.maintenance && self.agent == format!("{}-sentry-fix", self.factory)
    }
    pub(super) fn resolved(&self) -> bool {
        self.repair()
            && self.status == Status::Completed
            && self.board == format!("{}-issues", self.factory)
            && !self.parent.is_empty()
            && issue(&self.input).is_some_and(|pair| {
                self.output
                    .trim_end()
                    .lines()
                    .last()
                    .and_then(|l| l.strip_prefix("SENTRY_RESUELTO "))
                    == Some(pair)
            })
    }
    pub(super) fn validate_issues(&self) -> Result<(), String> {
        if !self.detector() {
            return Ok(());
        }
        let queue = format!("{}-issues", self.factory);
        let pending = format!("{}-pending", self.factory);
        if !self.worker()?.agent_routing
            || !self.worker()?.outputs.contains(&queue)
            || !self.review_outputs.contains(&pending)
            || self.review_outputs.contains(&queue)
            || self
                .deliveries
                .iter()
                .any(|d| d.board != queue || issue(&d.text).is_none())
        {
            return Err(format!(
                "Send one SENTRY <shortId> <numericId> per task to {queue}. Keep review on {pending} only."
            ));
        }
        Ok(())
    }

    pub(super) fn handoff(&self, db: &Connection) -> rusqlite::Result<()> {
        if !self.detector() {
            for child in self.successors() {
                insert(db, child, None)?;
            }
            if !self.resolved() {
                return Ok(());
            }
        } else if self.status != Status::Completed || self.deliveries.is_empty() {
            return Ok(());
        }
        let pending = format!("{}-pending", self.factory);
        let mut cards = db
            .prepare(
                "SELECT c.data FROM factory_tasks c JOIN factory_tasks p
          ON p.workspace=c.workspace AND p.id=json_extract(c.data,'$.parent')
          WHERE c.workspace=?1 AND c.board=?2 AND c.status='review' AND c.agent=''
          AND p.agent=?3 AND json_extract(p.data,'$.factory')=?4 AND json_extract(p.data,'$.maintenance')=1",
            )?
            .query_map(
                params![self.workspace, pending, format!("{}-sentry", self.factory),self.factory],
                read,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if self.resolved() {
            for card in &mut cards {
                if card.parent == self.parent && issue(&card.input) == issue(&self.input) {
                    card.assignee.clear();
                    card.transition(
                        Status::Completed,
                        format!("Sentry resolution verified by task {}", self.id),
                    );
                    settle_row(db, card)?;
                }
            }
        } else {
            for child in self.successors() {
                if cards.iter().any(|c| issue(&c.input) == issue(&child.input)) {
                    continue;
                }
                let mut card = Task::new(&self.workspace, &child.input);
                card.parent = self.id.clone();
                card.input_artifacts.clone_from(&child.input_artifacts);
                cards.push(insert(
                    db,
                    card.arrive(&pending, true, "Sentry issue"),
                    None,
                )?);
                insert(db, child, None)?;
            }
        }
        Ok(())
    }
}
