//! WebAuthn checks for the relying parties Factory serves: itself on localhost and,
//! when the operator sets one, its public HTTPS address.
//! Browsers reject IP addresses as relying parties, so 127.0.0.1 cannot be used.
//! Attestation is not requested. Registration trusts the signed-in account.
use super::Result;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ciborium::Value as Cbor;
use ring::signature;
use schemars::JsonSchema;
use serde::Deserialize;
use sha2::{Digest, Sha256};

pub(super) const RP_ID: &str = "localhost";
/// COSE algorithms in order of preference: Ed25519, ES256 and RS256 (Windows Hello).
pub(super) const ALGORITHMS: [i64; 3] = [-8, -7, -257];

/// An exact origin and the relying party ID its passkeys belong to.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Site {
    pub origin: String,
    pub rp: String,
}

const INVALID: &str = "Your browser returned an invalid passkey response. Try again.";
const PRESENT: u8 = 1;
const VERIFIED: u8 = 1 << 2;
const ATTESTED: u8 = 1 << 6;

/// RegistrationResponseJSON from PublicKeyCredential.toJSON(). Other fields are ignored.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
pub struct Registration {
    response: RegistrationResponse,
}

#[derive(Clone, Debug, Deserialize, JsonSchema)]
struct RegistrationResponse {
    #[serde(rename = "clientDataJSON")]
    client_data: String,
    #[serde(rename = "attestationObject")]
    attestation: String,
}

/// AuthenticationResponseJSON from PublicKeyCredential.toJSON(). Other fields are ignored.
#[derive(Clone, Debug, Deserialize)]
pub struct Assertion {
    id: String,
    response: AssertionResponse,
}

#[derive(Clone, Debug, Deserialize)]
struct AssertionResponse {
    #[serde(rename = "clientDataJSON")]
    client_data: String,
    #[serde(rename = "authenticatorData")]
    authenticator_data: String,
    signature: String,
    #[serde(rename = "userHandle")]
    user_handle: Option<String>,
}

pub(super) struct NewCredential {
    pub challenge: Vec<u8>,
    pub id: Vec<u8>,
    pub public_key: Vec<u8>,
    pub count: u32,
}

/// Origin, relying party and user verification are checked. The caller still
/// has to consume the challenge and verify the signature with the stored key.
pub(super) struct Presented {
    pub challenge: Vec<u8>,
    pub id: Vec<u8>,
    pub user: Option<Vec<u8>>,
    pub count: u32,
    message: Vec<u8>,
    signature: Vec<u8>,
}

pub(super) fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn decode(text: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).map_err(|_| INVALID.into())
}

#[derive(Deserialize)]
struct ClientData {
    #[serde(rename = "type")]
    kind: String,
    challenge: String,
    origin: String,
    #[serde(default, rename = "crossOrigin")]
    cross_origin: bool,
}

fn client_data<'a>(raw: &[u8], kind: &str, sites: &'a [Site]) -> Result<(Vec<u8>, &'a Site)> {
    let data: ClientData = serde_json::from_slice(raw).map_err(|_| INVALID)?;
    if data.kind != kind {
        return Err(INVALID.into());
    }
    // Every web app on this machine shares the localhost relying party.
    // The exact origin, including the port, keeps them apart.
    let site = sites.iter().find(|site| site.origin == data.origin);
    match site.filter(|_| !data.cross_origin) {
        Some(site) => Ok((decode(&data.challenge)?, site)),
        None => {
            let origins: Vec<_> = sites.iter().map(|site| site.origin.as_str()).collect();
            Err(format!(
                "Open Factory at {} to use passkeys.",
                origins.join(" or ")
            ))
        }
    }
}

struct AuthenticatorData<'a> {
    flags: u8,
    count: u32,
    rest: &'a [u8],
}

fn authenticator_data<'a>(raw: &'a [u8], rp_id: &str) -> Result<AuthenticatorData<'a>> {
    let (rp, rest) = raw.split_at_checked(32).ok_or(INVALID)?;
    let (&[flags, a, b, c, d], rest) = rest.split_first_chunk::<5>().ok_or(INVALID)?;
    if rp != Sha256::digest(rp_id).as_slice() || flags & PRESENT == 0 {
        return Err(INVALID.into());
    }
    if flags & VERIFIED == 0 {
        return Err("Unlock your passkey with a fingerprint, face or PIN.".into());
    }
    Ok(AuthenticatorData {
        flags,
        count: u32::from_be_bytes([a, b, c, d]),
        rest,
    })
}

pub(super) fn register(input: &Registration, sites: &[Site]) -> Result<NewCredential> {
    let client = decode(&input.response.client_data)?;
    let (challenge, site) = client_data(&client, "webauthn.create", sites)?;
    let object: Cbor = ciborium::from_reader(decode(&input.response.attestation)?.as_slice())
        .map_err(|_| INVALID)?;
    let raw = object
        .as_map()
        .and_then(|map| {
            map.iter()
                .find(|(key, _)| key.as_text() == Some("authData"))
        })
        .and_then(|(_, value)| value.as_bytes())
        .ok_or(INVALID)?;
    let data = authenticator_data(raw, &site.rp)?;
    if data.flags & ATTESTED == 0 {
        return Err(INVALID.into());
    }
    // AAGUID (16 bytes), credential ID length, credential ID, COSE key, extensions.
    let (_, rest) = data.rest.split_at_checked(16).ok_or(INVALID)?;
    let (length, rest) = rest.split_first_chunk::<2>().ok_or(INVALID)?;
    let (id, key) = rest
        .split_at_checked(u16::from_be_bytes(*length).into())
        .ok_or(INVALID)?;
    if id.is_empty() || id.len() > 1023 {
        return Err(INVALID.into());
    }
    let mut unread = key;
    let _: Cbor = ciborium::from_reader(&mut unread).map_err(|_| INVALID)?;
    let public_key = key[..key.len() - unread.len()].to_vec();
    if PublicKey::parse(&public_key).is_none() {
        return Err("This passkey uses an unsupported key type.".into());
    }
    Ok(NewCredential {
        challenge,
        id: id.to_vec(),
        public_key,
        count: data.count,
    })
}

pub(super) fn present(input: &Assertion, sites: &[Site]) -> Result<Presented> {
    let client = decode(&input.response.client_data)?;
    let (challenge, site) = client_data(&client, "webauthn.get", sites)?;
    let mut message = decode(&input.response.authenticator_data)?;
    let count = authenticator_data(&message, &site.rp)?.count;
    message.extend_from_slice(&Sha256::digest(&client));
    Ok(Presented {
        challenge,
        id: decode(&input.id)?,
        user: input
            .response
            .user_handle
            .as_deref()
            .map(decode)
            .transpose()?,
        count,
        message,
        signature: decode(&input.response.signature)?,
    })
}

impl Presented {
    pub(super) fn signed_by(&self, public_key: &[u8]) -> bool {
        PublicKey::parse(public_key).is_some_and(|key| key.verify(&self.message, &self.signature))
    }
}

enum PublicKey {
    Ed25519(Vec<u8>),
    P256(Vec<u8>),
    Rsa { n: Vec<u8>, e: Vec<u8> },
}

impl PublicKey {
    fn parse(cose: &[u8]) -> Option<Self> {
        let value: Cbor = ciborium::from_reader(cose).ok()?;
        let map = value.as_map()?;
        let get = |label: i64| {
            map.iter()
                .find(|(key, _)| key.as_integer() == Some(label.into()))
                .map(|(_, value)| value)
        };
        let int = |label| i64::try_from(get(label)?.as_integer()?).ok();
        let bytes = |label| get(label)?.as_bytes().cloned();
        let coordinate = |label| bytes(label).filter(|b| b.len() == 32);
        match (int(1)?, int(3)?) {
            (1, -8) if int(-1)? == 6 => Some(Self::Ed25519(coordinate(-2)?)),
            (2, -7) if int(-1)? == 1 => {
                let mut point = vec![4];
                point.extend(coordinate(-2)?);
                point.extend(coordinate(-3)?);
                Some(Self::P256(point))
            }
            (3, -257) => Some(Self::Rsa {
                n: bytes(-1)?,
                e: bytes(-2)?,
            }),
            _ => None,
        }
    }

    fn verify(&self, message: &[u8], sig: &[u8]) -> bool {
        match self {
            Self::Ed25519(key) => {
                signature::UnparsedPublicKey::new(&signature::ED25519, key).verify(message, sig)
            }
            Self::P256(key) => {
                signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_ASN1, key)
                    .verify(message, sig)
            }
            Self::Rsa { n, e } => signature::RsaPublicKeyComponents { n, e }.verify(
                &signature::RSA_PKCS1_2048_8192_SHA256,
                message,
                sig,
            ),
        }
        .is_ok()
    }
}
