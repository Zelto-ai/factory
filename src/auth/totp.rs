//! Time-based codes (RFC 6238) as every authenticator app generates by default:
//! HMAC-SHA1, six digits, 30 seconds.
use super::Result;
use qrcode::{QrCode, render::svg, render::unicode};
use rand::{RngCore, rngs::OsRng};
use ring::hmac;

const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const PERIOD: i64 = 30;

pub(super) fn secret() -> [u8; 20] {
    let mut bytes = [0; 20];
    OsRng.fill_bytes(&mut bytes);
    bytes
}

/// Base32 without padding.
pub(super) fn base32(bytes: &[u8]) -> String {
    let mut text = String::new();
    let (mut buffer, mut bits) = (0u32, 0);
    for byte in bytes {
        buffer = (buffer << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            text.push(char::from(ALPHABET[(buffer >> bits) as usize & 31]));
        }
    }
    if bits > 0 {
        text.push(char::from(ALPHABET[(buffer << (5 - bits)) as usize & 31]));
    }
    text
}

fn code(secret: &[u8], step: i64) -> u32 {
    let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, secret);
    let tag = hmac::sign(&key, &step.to_be_bytes());
    let tag = tag.as_ref();
    let at = usize::from(tag[tag.len() - 1] & 15);
    let word = u32::from_be_bytes([tag[at] & 0x7f, tag[at + 1], tag[at + 2], tag[at + 3]]);
    word % 1_000_000
}

/// Return the matching time step. Allow one step of clock drift each way, but
/// never a step that was already used.
pub(super) fn matches(secret: &[u8], input: &str, now: i64, last: i64) -> Option<i64> {
    if input.len() != 6 || !input.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let input: u32 = input.parse().ok()?;
    let current = now / PERIOD;
    (current - 1..=current + 1).find(|step| *step > last && code(secret, *step) == input)
}

pub(super) fn uri(secret: &[u8], email: &str) -> String {
    let mut account = String::new();
    for byte in email.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            account.push(char::from(byte));
        } else {
            account.push_str(&format!("%{byte:02X}"));
        }
    }
    format!(
        "otpauth://totp/Factory:{account}?secret={}&issuer=Factory&algorithm=SHA1&digits=6&period={PERIOD}",
        base32(secret)
    )
}

fn qr(uri: &str) -> Result<QrCode> {
    QrCode::new(uri).map_err(|_| "Could not draw the QR code. Enter the key by hand.".into())
}

pub(super) fn image(uri: &str) -> Result<String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let image = qr(uri)?
        .render::<svg::Color>()
        .min_dimensions(200, 200)
        .build();
    Ok(format!(
        "data:image/svg+xml;base64,{}",
        STANDARD.encode(image)
    ))
}

/// Draw a setup link with blocks for the light modules. Print it with a light
/// foreground on a dark background so phone cameras can read it.
pub fn terminal_qr(uri: &str) -> Result<String> {
    Ok(qr(uri)?
        .render::<unicode::Dense1x2>()
        .dark_color(unicode::Dense1x2::Light)
        .light_color(unicode::Dense1x2::Dark)
        .build())
}

#[cfg(test)]
pub(super) fn current(secret: &[u8], now: i64) -> String {
    format!("{:06}", code(secret, now / PERIOD))
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 6238 appendix B and RFC 4648 section 10.
    #[test]
    fn matches_published_vectors() {
        let secret = b"12345678901234567890";
        for (now, expected) in [
            (59, "287082"),
            (1111111109, "081804"),
            (1111111111, "050471"),
            (1234567890, "005924"),
            (2000000000, "279037"),
            (20000000000, "353130"),
        ] {
            assert_eq!(current(secret, now), expected);
            assert_eq!(matches(secret, expected, now, 0), Some(now / 30));
        }
        assert_eq!(base32(b"foobar"), "MZXW6YTBOI");
        assert_eq!(base32(b"fooba"), "MZXW6YTB");
        assert_eq!(base32(b"f"), "MY");
    }

    #[test]
    fn allows_one_step_of_drift_but_no_reuse_or_loose_input() {
        let secret = secret();
        let now = 1_800_000_000;
        let step = now / 30;
        for (offset, allowed) in [
            (-60, false),
            (-30, true),
            (0, true),
            (30, true),
            (60, false),
        ] {
            let input = current(&secret, now + offset);
            assert_eq!(matches(&secret, &input, now, 0).is_some(), allowed);
        }
        let input = current(&secret, now);
        assert_eq!(matches(&secret, &input, now, step), None);
        assert_eq!(matches(&secret, &format!("+{}", &input[1..]), now, 0), None);
        assert_eq!(matches(&secret, "", now, 0), None);
    }

    #[test]
    fn setup_link_escapes_the_account() {
        let uri = uri(b"12345678901234567890", "a+b&secret=x@example.org");
        assert!(uri.starts_with(
            "otpauth://totp/Factory:a%2Bb%26secret%3Dx%40example.org?secret=GEZDGNBV"
        ));
        assert_eq!(uri.matches("secret=").count(), 1);
        assert!(
            image(&uri)
                .unwrap()
                .starts_with("data:image/svg+xml;base64,")
        );
        assert!(terminal_qr(&uri).unwrap().lines().count() > 10);
    }
}
