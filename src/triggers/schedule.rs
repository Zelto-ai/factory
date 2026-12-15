use crate::model::Trigger;
use chrono::{DateTime, SecondsFormat};
use chrono_tz::Tz;
use croner::Cron;

fn parse(cron: &str, timezone: &str) -> Result<(Cron, Tz), String> {
    if cron.len() > 100 || cron.split_whitespace().count() != 5 {
        return Err(
            "Enter five cron fields (minute hour day month weekday), up to 100 bytes.".into(),
        );
    }
    let zone = timezone
        .parse()
        .map_err(|_| "Use an IANA time zone like America/Los_Angeles or UTC.")?;
    let schedule = cron
        .parse()
        .map_err(|e| format!("Invalid cron expression. {e}"))?;
    Ok((schedule, zone))
}

/// Next occurrences strictly after `now` (Unix seconds). Preserve the local
/// offset in the preview so a change in daylight saving time is visible.
pub fn preview(cron: &str, timezone: &str, now: i64, count: usize) -> Result<Vec<String>, String> {
    let (schedule, zone) = parse(cron, timezone)?;
    let mut from = DateTime::from_timestamp_secs(now)
        .ok_or("Invalid preview time.")?
        .with_timezone(&zone);
    (0..count)
        .map(|_| {
            from = schedule
                .find_next_occurrence(&from, false)
                .map_err(|_| "This schedule has no future run. Check the day and month.")?;
            Ok(from.to_rfc3339_opts(SecondsFormat::Secs, true))
        })
        .collect()
}

/// The current UTC minute is the idempotency slot, independent of tick jitter.
/// Use the same search as preview rather than matching wall-clock fields so
/// skipped and repeated times at DST boundaries follow exactly the same rules.
pub fn due(trigger: &Trigger, now: i64) -> Option<i64> {
    if !trigger.enabled || trigger.kind != "schedule" {
        return None;
    }
    let slot = now.checked_sub(now.rem_euclid(60))?;
    let (schedule, zone) = parse(&trigger.cron, &trigger.timezone).ok()?;
    let before = DateTime::from_timestamp_secs(slot.checked_sub(1)?)?.with_timezone(&zone);
    let next = schedule.find_next_occurrence(&before, false).ok()?;
    (next.timestamp() == slot).then_some(slot)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unix(date: &str) -> i64 {
        DateTime::parse_from_rfc3339(date).unwrap().timestamp()
    }

    fn weekday() -> Trigger {
        Trigger {
            kind: "schedule".into(),
            enabled: true,
            cron: "0 9 * * 1-5".into(),
            timezone: "America/Los_Angeles".into(),
            ..Default::default()
        }
    }

    #[test]
    fn weekdays_resume_after_the_weekend_at_local_time() {
        let t = weekday();
        let friday = unix("2026-03-06T16:59:00Z");
        let times = preview(&t.cron, &t.timezone, friday, 2).unwrap();
        assert_eq!(
            times,
            ["2026-03-06T09:00:00-08:00", "2026-03-09T09:00:00-07:00"]
        );
        for instant in times {
            let at = unix(&instant);
            assert_eq!(due(&t, at), Some(at));
            assert_eq!(due(&t, at + 59), Some(at));
            assert_eq!(due(&t, at + 60), None);
        }
        assert_eq!(due(&t, unix("2026-03-07T17:00:00Z")), None);
    }

    #[test]
    fn fixed_time_gap_and_overlap_match_preview() {
        let mut t = weekday();
        t.cron = "30 2 * * *".into();
        let gap = unix("2026-03-08T10:00:00Z");
        assert_eq!(
            unix(&preview(&t.cron, &t.timezone, gap - 3600, 1).unwrap()[0]),
            gap
        );
        assert_eq!(due(&t, gap), Some(gap));

        t.cron = "30 1 * * *".into();
        let first = unix("2026-11-01T08:30:00Z");
        assert_eq!(
            unix(&preview(&t.cron, &t.timezone, first - 3600, 1).unwrap()[0]),
            first
        );
        assert_eq!(due(&t, first), Some(first));
        assert_eq!(due(&t, first + 3600), None);
    }

    #[test]
    fn interval_runs_on_both_sides_of_the_fall_back() {
        let mut t = weekday();
        t.cron = "*/15 * * * *".into();
        let first = unix("2026-11-01T08:45:00Z");
        let times = preview(&t.cron, &t.timezone, first, 2).unwrap();
        assert_eq!(
            times,
            ["2026-11-01T01:00:00-08:00", "2026-11-01T01:15:00-08:00"]
        );
        assert_eq!(due(&t, first + 900), Some(first + 900));
        t.enabled = false;
        assert_eq!(due(&t, first + 900), None);
    }

    #[test]
    fn invalid_and_impossible_patterns_do_not_run() {
        for cron in [
            "* * * * * *",
            "61 * * * *",
            "0 0 31 2 *",
            "*/0 * * * *",
            "@daily",
        ] {
            assert!(preview(cron, "UTC", 1_800_000_000, 1).is_err(), "{cron}");
        }
        assert!(preview("* * * * *", "Invalid/Zone", 1_800_000_000, 1).is_err());
        assert_eq!(due(&weekday(), i64::MIN), None);
    }
}
