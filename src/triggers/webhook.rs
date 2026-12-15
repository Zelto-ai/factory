use crate::{engine::check_text, model::Trigger};
use axum::http::{HeaderMap, StatusCode};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::Sha256;

#[derive(Debug, PartialEq, Eq)]
pub enum Delivery {
    Challenge(String),
    Ignore,
    Task { id: String, input: String },
}

pub(super) fn validate(trigger: &Trigger) -> Result<(), String> {
    let valid_env = trigger
        .secret_env
        .strip_prefix("FACTORY_HOOK_")
        .is_some_and(|suffix| {
            !suffix.is_empty()
                && suffix
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
        });
    if !valid_env {
        return Err("Choose a secret_env name like FACTORY_HOOK_SUPPORT (uppercase letters, digits and underscores).".into());
    }
    if trigger.kind == "slack"
        && (!trigger.channel.starts_with(['C', 'G', 'D'])
            || trigger.channel.len() < 2
            || !trigger
                .channel
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()))
    {
        return Err("Use the Slack channel ID, e.g. C01234567.".into());
    }
    Ok(())
}

type HookError = (StatusCode, String);

fn invalid(message: &str) -> HookError {
    (StatusCode::BAD_REQUEST, message.into())
}

/// Verify the original bytes before parsing. Never return credentials or
/// request bodies in errors. Callers must deduplicate event IDs durably.
pub fn receive(
    workspace: &str,
    trigger: &Trigger,
    headers: &HeaderMap,
    body: &[u8],
    now: i64,
) -> Result<Delivery, HookError> {
    if !trigger.enabled || !matches!(trigger.kind.as_str(), "webhook" | "slack") {
        return Err((StatusCode::NOT_FOUND, "No active webhook.".into()));
    }
    validate(trigger).map_err(|e| invalid(&e))?;
    let secret = signing_secret(trigger).ok_or_else(|| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "Webhook secret unavailable.".into(),
        )
    })?;
    decode(workspace, trigger, headers, body, now, secret.as_bytes())
}

fn signing_secret(trigger: &Trigger) -> Option<String> {
    std::env::var(&trigger.secret_env)
        .ok()
        .filter(|s| !s.trim().is_empty())
}

pub(crate) fn has_secret(trigger: &Trigger) -> bool {
    signing_secret(trigger).is_some()
}

fn decode(
    workspace: &str,
    trigger: &Trigger,
    headers: &HeaderMap,
    body: &[u8],
    now: i64,
    secret: &[u8],
) -> Result<Delivery, HookError> {
    if !verify(workspace, trigger, headers, body, now, secret) {
        return Err((
            StatusCode::UNAUTHORIZED,
            "Invalid or expired signature.".into(),
        ));
    }
    if trigger.kind == "slack" {
        return slack_event(body, &trigger.channel);
    }
    #[derive(Deserialize)]
    struct Event {
        id: String,
        text: String,
    }
    let event: Event = serde_json::from_slice(body)
        .map_err(|_| invalid("Send a JSON object with string fields id and text."))?;
    task(event.id, event.text)
}

fn verify(
    workspace: &str,
    trigger: &Trigger,
    headers: &HeaderMap,
    body: &[u8],
    now: i64,
    secret: &[u8],
) -> bool {
    let (clock, signature, prefix) = if trigger.kind == "slack" {
        ("x-slack-request-timestamp", "x-slack-signature", "v0=")
    } else {
        ("x-factory-timestamp", "x-factory-signature", "sha256=")
    };
    let header = |name: &str| {
        let mut values = headers.get_all(name).iter();
        let value = values.next()?.to_str().ok()?;
        values.next().is_none().then_some(value)
    };
    let Some(timestamp) = header(clock) else {
        return false;
    };
    if !timestamp
        .parse::<i64>()
        .is_ok_and(|t| now.abs_diff(t) <= 300)
    {
        return false;
    }
    let Some(digest) = header(signature).and_then(|s| s.strip_prefix(prefix)) else {
        return false;
    };
    let mut expected = [0; 32];
    if hex::decode_to_slice(digest, &mut expected).is_err() {
        return false;
    }

    // Bind generic signatures to a specific destination, even when two
    // endpoints share a key. Slack defines its own v0 signing format.
    let base = if trigger.kind == "slack" {
        format!("v0:{timestamp}:")
    } else {
        format!("{timestamp}.{workspace}.{}.", trigger.id)
    };
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("HMAC accepts any key length");
    mac.update(base.as_bytes());
    mac.update(body);
    mac.verify_slice(&expected).is_ok()
}

fn task(id: String, input: String) -> Result<Delivery, HookError> {
    if id.len() > 256 || id.trim().is_empty() || id.chars().any(char::is_control) {
        return Err(invalid(
            "Use a nonempty event ID of up to 256 bytes without control characters.",
        ));
    }
    check_text(&input).map_err(|e| invalid(&e))?;
    Ok(Delivery::Task { id, input })
}

fn slack_event(body: &[u8], channel: &str) -> Result<Delivery, HookError> {
    let payload: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| invalid("Invalid Slack payload."))?;
    match payload["type"].as_str() {
        Some("url_verification") => payload["challenge"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(|s| Delivery::Challenge(s.into()))
            .ok_or_else(|| invalid("Missing challenge.")),
        Some("event_callback") => {
            let event = &payload["event"];
            // Exclude edits, bot output and non-message events to avoid loops.
            if event["type"] != "message"
                || event["channel"] != channel
                || !event["bot_id"].is_null()
                || !event["subtype"].is_null()
                || event["text"].as_str().is_none_or(|s| s.trim().is_empty())
            {
                return Ok(Delivery::Ignore);
            }
            task(
                payload["event_id"].as_str().unwrap_or_default().into(),
                event["text"].as_str().unwrap_or_default().into(),
            )
        }
        _ => Ok(Delivery::Ignore),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_800_000_000;
    const KEY: &[u8] = b"synthetic-test-key";

    fn hook(kind: &str) -> Trigger {
        Trigger {
            id: "ticket".into(),
            kind: kind.into(),
            channel: "C42".into(),
            secret_env: "FACTORY_HOOK_TEST".into(),
            ..Default::default()
        }
    }

    // Fixed signatures computed independently with Python's hmac.digest.
    #[test]
    fn custom_hook_binds_raw_bytes_timestamp_and_destination() {
        let mut t = hook("webhook");
        let body = br#"{"id":"issue-1","text":"fix login"}"#;
        let mut h = HeaderMap::new();
        h.insert("X-Factory-Timestamp", "1800000000".parse().unwrap());
        h.insert(
            "X-Factory-Signature",
            "sha256=a6801640c4c9726900e18a5f225569f047e644eb4f4fd2620f940751fc498617"
                .parse()
                .unwrap(),
        );
        assert_eq!(
            decode("ops", &t, &h, body, NOW + 300, KEY),
            Ok(Delivery::Task {
                id: "issue-1".into(),
                input: "fix login".into()
            })
        );
        for now in [NOW + 301, NOW - 301, i64::MIN] {
            assert_eq!(
                decode("ops", &t, &h, body, now, KEY).unwrap_err().0,
                StatusCode::UNAUTHORIZED
            );
        }
        assert!(!verify("other", &t, &h, body, NOW, KEY));
        assert!(!verify(
            "ops",
            &t,
            &h,
            &[&body[..], b" "].concat(),
            NOW,
            KEY
        ));
        assert!(!verify("ops", &t, &h, body, NOW, b"wrong"));
        t.id = "other".into();
        assert!(!verify("ops", &t, &h, body, NOW, KEY));
        t.id = "ticket".into();
        h.append("X-Factory-Timestamp", "1800000000".parse().unwrap());
        assert!(!verify("ops", &t, &h, body, NOW, KEY));
    }

    #[test]
    fn slack_challenge_and_message_require_valid_signatures() {
        let t = hook("slack");
        let mut h = HeaderMap::new();
        h.insert("X-Slack-Request-Timestamp", "1800000000".parse().unwrap());
        let challenge = br#"{"type":"url_verification","challenge":"abc123"}"#;
        assert!(decode("ops", &t, &h, challenge, NOW, KEY).is_err());
        h.insert(
            "X-Slack-Signature",
            "v0=c8afb0b098465dd34c224a3aabef8c12f1299008d17af11b85fd397957e6a32e"
                .parse()
                .unwrap(),
        );
        assert_eq!(
            decode("ops", &t, &h, challenge, NOW, KEY),
            Ok(Delivery::Challenge("abc123".into()))
        );
        let message = br#"{"type":"event_callback","event_id":"E77","event":{"type":"message","channel":"C42","text":"fix login"}}"#;
        assert!(decode("ops", &t, &h, message, NOW, KEY).is_err());
        h.insert(
            "X-Slack-Signature",
            "v0=1e101a62b5129d7cfa4189c298c36cdcc024f5f423a6a9759f2d6163a96db1be"
                .parse()
                .unwrap(),
        );
        assert_eq!(
            decode("ops", &t, &h, message, NOW, KEY),
            Ok(Delivery::Task {
                id: "E77".into(),
                input: "fix login".into()
            })
        );
    }

    #[test]
    fn slack_skips_unrelated_channels_bots_edits_and_empty_messages() {
        for (key, value) in [
            ("channel", "C-other"),
            ("type", "reaction_added"),
            ("bot_id", "B23"),
            ("subtype", "message_changed"),
            ("text", " "),
        ] {
            let mut payload = json!({"type":"event_callback","event_id":"E77","event":{"type":"message","channel":"C42","text":"fix login"}});
            payload["event"][key] = value.into();
            assert_eq!(
                slack_event(payload.to_string().as_bytes(), "C42"),
                Ok(Delivery::Ignore)
            );
        }
    }

    #[test]
    fn empty_events_invalid_credentials_and_inactive_triggers_fail_closed() {
        assert!(task(" ".into(), "work".into()).is_err());
        assert!(task("E77".into(), " ".into()).is_err());
        let mut t = hook("slack");
        assert!(validate(&t).is_ok());
        t.channel = "#general".into();
        assert!(validate(&t).is_err());
        let mut t = hook("webhook");
        for name in [
            "",
            "PATH",
            "FACTORY_HOOK_",
            "FACTORY_HOOK_lowercase",
            "FACTORY_HOOK_X=1",
        ] {
            t.secret_env = name.into();
            assert!(validate(&t).is_err());
        }
        t.enabled = false;
        assert_eq!(
            receive("ops", &t, &HeaderMap::new(), b"", NOW)
                .unwrap_err()
                .0,
            StatusCode::NOT_FOUND
        );
    }
}
