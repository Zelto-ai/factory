use super::*;
use ciborium::{Value as Cbor, cbor};
use ring::{
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, Ed25519KeyPair, KeyPair},
};
use sha2::{Digest, Sha256};
use std::path::Path;

static PASSWORD: std::sync::LazyLock<String> = std::sync::LazyLock::new(random_id);
const OWNER: &str = "owner@example.org";
const MEMBER: &str = "member@example.org";
const ORIGIN: &str = "http://localhost:4141";
const ALL: u8 = 0b101;
const LOCAL: SecurityRequest = SecurityRequest::PasskeyOptions { origin: None };

enum Key {
    P256(EcdsaKeyPair),
    Ed25519(Ed25519KeyPair),
}

/// A software authenticator that can also misbehave.
struct Device {
    key: Key,
    id: Vec<u8>,
    origin: String,
    rp: String,
    flags: u8,
    count: u32,
}

impl Device {
    fn new(id: &[u8]) -> Self {
        let rng = SystemRandom::new();
        let alg = &ECDSA_P256_SHA256_ASN1_SIGNING;
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
        Self {
            key: Key::P256(EcdsaKeyPair::from_pkcs8(alg, pkcs8.as_ref(), &rng).unwrap()),
            id: id.into(),
            origin: ORIGIN.into(),
            rp: webauthn::RP_ID.into(),
            flags: ALL,
            count: 0,
        }
    }

    fn cose(&self) -> Vec<u8> {
        let bytes = |b: &[u8]| Cbor::Bytes(b.into());
        let value = match &self.key {
            Key::P256(key) => {
                let point = key.public_key().as_ref();
                cbor!({1 => 2, 3 => -7, -1 => 1, -2 => bytes(&point[1..33]), -3 => bytes(&point[33..])})
            }
            Key::Ed25519(key) => {
                cbor!({1 => 1, 3 => -8, -1 => 6, -2 => bytes(key.public_key().as_ref())})
            }
        };
        let mut out = vec![];
        ciborium::into_writer(&value.unwrap(), &mut out).unwrap();
        out
    }

    fn data(&self, extra: u8) -> Vec<u8> {
        let mut data = Sha256::digest(&self.rp).to_vec();
        data.push(self.flags | extra);
        data.extend(self.count.to_be_bytes());
        data
    }

    fn client(&self, kind: &str, options: &Value) -> Vec<u8> {
        json!({"type":kind,"challenge":options["publicKey"]["challenge"],"origin":self.origin})
            .to_string()
            .into_bytes()
    }

    fn create(&self, options: &Value) -> webauthn::Registration {
        // Attested data plus a trailing extension map, as some keys send.
        let mut data = self.data(0b1100_0000);
        data.extend([0; 16]);
        data.extend(u16::try_from(self.id.len()).unwrap().to_be_bytes());
        data.extend(&self.id);
        data.extend(self.cose());
        data.push(0xa0);
        let mut object = vec![];
        let value =
            cbor!({"fmt" => "none", "attStmt" => {}, "authData" => Cbor::Bytes(data)}).unwrap();
        ciborium::into_writer(&value, &mut object).unwrap();
        serde_json::from_value(json!({
            "id": webauthn::encode(&self.id), "type": "public-key",
            "response": {
                "clientDataJSON": webauthn::encode(&self.client("webauthn.create", options)),
                "attestationObject": webauthn::encode(&object),
                "transports": ["internal"],
            }
        }))
        .unwrap()
    }

    fn sign(&self, options: &Value, user: &str) -> Value {
        let client = self.client("webauthn.get", options);
        let data = self.data(0);
        let mut message = data.clone();
        message.extend(Sha256::digest(&client));
        let signature = match &self.key {
            Key::P256(key) => key
                .sign(&SystemRandom::new(), &message)
                .unwrap()
                .as_ref()
                .to_vec(),
            Key::Ed25519(key) => key.sign(&message).as_ref().to_vec(),
        };
        json!({
            "id": webauthn::encode(&self.id), "type": "public-key",
            "response": {
                "clientDataJSON": webauthn::encode(&client),
                "authenticatorData": webauthn::encode(&data),
                "signature": webauthn::encode(&signature),
                "userHandle": webauthn::encode(&hex::decode(user).unwrap()),
            }
        })
    }
}

fn password(text: &str) -> Password {
    Password(text.into())
}

fn fixture() -> (Auth, String) {
    let auth = Auth::open(Path::new(":memory:")).unwrap();
    auth.setup("Operator", OWNER, &PASSWORD).unwrap();
    auth.set_port(4141).unwrap();
    let id = auth.owner_id().unwrap();
    (auth, id)
}

fn call(auth: &Auth, user: &str, request: SecurityRequest) -> Result<Value> {
    auth.security(user, request, Some(&password(&PASSWORD)), false, None)
}

fn add(auth: &Auth, user: &str, device: &Device) -> Result<Value> {
    let options = call(auth, user, LOCAL)?;
    call(
        auth,
        user,
        SecurityRequest::AddPasskey {
            name: "Laptop".into(),
            credential: device.create(&options),
        },
    )
}

fn enter(auth: &Auth, device: &Device, user: &str) -> Result<String> {
    let options = auth.passkey_login_options(None)?;
    auth.login_with_passkey(&serde_json::from_value(device.sign(&options, user)).unwrap())
}

/// Enable an authenticator and leave the current code unused.
fn enable(auth: &Auth, user: &str) -> (Vec<u8>, Vec<String>) {
    call(auth, user, SecurityRequest::StartAuthenticator).unwrap();
    let secret: Vec<u8> = auth
        .lock()
        .unwrap()
        .query_row(
            "SELECT secret FROM authenticators WHERE user_id=?1",
            [user],
            |r| r.get(0),
        )
        .unwrap();
    let code = totp::current(&secret, now());
    let done = call(auth, user, SecurityRequest::ConfirmAuthenticator { code }).unwrap();
    assert_eq!(done["authenticator"]["enabled"], true);
    auth.lock()
        .unwrap()
        .execute("UPDATE authenticators SET last_step=0", [])
        .unwrap();
    let codes = done["recoveryCodes"].as_array().unwrap();
    let codes = codes.iter().map(|c| c.as_str().unwrap().into()).collect();
    (secret, codes)
}

#[test]
fn passkeys_sign_in_once_per_challenge_for_each_supported_key() {
    let (auth, owner) = fixture();
    assert!(!auth.has_passkeys().unwrap());
    let laptop = Device::new(b"laptop");
    let mut phone = Device::new(b"phone");
    let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
    phone.key = Key::Ed25519(Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap());
    for (device, total) in [(&laptop, 1), (&phone, 2)] {
        let status = add(&auth, &owner, device).unwrap();
        assert_eq!(status["passkeys"].as_array().unwrap().len(), total);
        let token = enter(&auth, device, &owner).unwrap();
        assert_eq!(auth.user(&token).unwrap().unwrap().id, owner);
    }
    assert!(auth.has_passkeys().unwrap());
    let status = call(&auth, &owner, SecurityRequest::Status).unwrap();
    assert!(status["passkeys"][0]["lastUsed"].is_i64());
    assert_eq!(status["url"], "http://localhost:4141/#security");

    let options = auth.passkey_login_options(None).unwrap();
    assert!(!options.to_string().contains(OWNER));
    let signed: webauthn::Assertion =
        serde_json::from_value(laptop.sign(&options, &owner)).unwrap();
    auth.login_with_passkey(&signed).unwrap();
    assert_eq!(auth.login_with_passkey(&signed).unwrap_err(), EXPIRED);
    let options = auth.passkey_login_options(None).unwrap();
    auth.lock()
        .unwrap()
        .execute("UPDATE passkey_challenges SET expires=unixepoch()", [])
        .unwrap();
    let late = serde_json::from_value(laptop.sign(&options, &owner)).unwrap();
    assert_eq!(auth.login_with_passkey(&late).unwrap_err(), EXPIRED);
}

#[test]
fn passkey_responses_from_other_sites_keys_or_unverified_people_fail() {
    let (auth, owner) = fixture();
    let mut device = Device::new(b"laptop");
    // An app on another local port shares the relying party but not the origin.
    device.origin = "http://localhost:3000".into();
    assert!(add(&auth, &owner, &device).is_err());
    device.origin = ORIGIN.into();
    device.flags = 1;
    assert!(add(&auth, &owner, &device).is_err());
    device.flags = ALL;
    add(&auth, &owner, &device).unwrap();
    assert!(add(&auth, &owner, &device).is_err(), "duplicate credential");

    for (origin, rp, flags) in [
        ("http://localhost:3000", "localhost", ALL),
        ("http://127.0.0.1:4141", "localhost", ALL),
        ("https://localhost:4141", "localhost", ALL),
        (ORIGIN, "example.org", ALL),
        (ORIGIN, "localhost", 1),
        (ORIGIN, "localhost", 4),
    ] {
        (device.origin, device.rp, device.flags) = (origin.into(), rp.into(), flags);
        assert!(
            enter(&auth, &device, &owner).is_err(),
            "{origin} {rp} {flags}"
        );
    }
    (device.origin, device.rp, device.flags) = (ORIGIN.into(), "localhost".into(), ALL);
    // The right credential ID signed by the wrong key, or for another account.
    assert_eq!(
        enter(&auth, &Device::new(b"laptop"), &owner).unwrap_err(),
        BAD_PASSKEY
    );
    assert_eq!(
        enter(&auth, &device, &"ab".repeat(32)).unwrap_err(),
        BAD_PASSKEY
    );
    assert_eq!(
        enter(&auth, &Device::new(b"unknown"), &owner).unwrap_err(),
        BAD_PASSKEY
    );
    // A sign-in challenge cannot register a passkey, and the reverse.
    let options = auth.passkey_login_options(None).unwrap();
    let request = SecurityRequest::AddPasskey {
        name: "Swap".into(),
        credential: Device::new(b"swap").create(&options),
    };
    assert_eq!(call(&auth, &owner, request).unwrap_err(), EXPIRED);
    let options = call(&auth, &owner, LOCAL).unwrap();
    let signed = serde_json::from_value(device.sign(&options, &owner)).unwrap();
    assert_eq!(auth.login_with_passkey(&signed).unwrap_err(), EXPIRED);
    enter(&auth, &device, &owner).unwrap();
}

#[test]
fn a_counter_that_does_not_grow_reveals_a_copied_key() {
    let (auth, owner) = fixture();
    let mut device = Device::new(b"key");
    device.count = 7;
    add(&auth, &owner, &device).unwrap();
    assert!(enter(&auth, &device, &owner).is_err());
    device.count = 8;
    enter(&auth, &device, &owner).unwrap();
    device.count = 0;
    assert!(enter(&auth, &device, &owner).is_err());
}

#[test]
fn accounts_manage_only_their_own_sign_in_methods_with_a_password() {
    let (auth, owner) = fixture();
    let invite = auth.invite("studio", MEMBER, "viewer").unwrap();
    let token = auth.accept(&invite, "Member", MEMBER, &PASSWORD).unwrap();
    let member = auth.user(&token).unwrap().unwrap().id;
    let device = Device::new(b"laptop");
    let status = add(&auth, &owner, &device).unwrap();
    let id = status["passkeys"][0]["id"].as_str().unwrap().to_owned();
    let rename = |name: &str| SecurityRequest::RenamePasskey {
        id: id.clone(),
        name: name.into(),
    };
    let remove = || SecurityRequest::RemovePasskey { id: id.clone() };
    assert!(call(&auth, &member, rename("Mine")).is_err());
    assert!(call(&auth, &member, remove()).is_err());
    assert!(call(&auth, &owner, rename("  ")).is_err());
    assert!(call(&auth, &owner, rename("a\nb")).is_err());
    // A challenge issued to one account cannot add a passkey to another.
    let options = call(&auth, &owner, LOCAL).unwrap();
    let request = SecurityRequest::AddPasskey {
        name: "Stolen".into(),
        credential: Device::new(b"other").create(&options),
    };
    assert_eq!(call(&auth, &member, request).unwrap_err(), EXPIRED);

    enable(&auth, &owner);
    for request in [
        LOCAL,
        remove(),
        SecurityRequest::StartAuthenticator,
        SecurityRequest::RecoveryCodes,
        SecurityRequest::RemoveAuthenticator,
    ] {
        assert!(request.accepts_secret());
        for wrong in [None, Some(password(&random_id()))] {
            let result = auth.security(&owner, request.clone(), wrong.as_ref(), false, None);
            assert!(result.is_err(), "{request:?}");
        }
    }
    assert!(
        auth.security(&owner, rename("Work"), None, false, Some(&member))
            .is_err()
    );
    let renamed = auth
        .security(&owner, rename(" Work "), None, false, Some(&owner))
        .unwrap();
    assert_eq!(renamed["passkeys"][0]["name"], "Work");
    assert_eq!(renamed["authenticator"]["enabled"], true);
    call(&auth, &owner, remove()).unwrap();
    assert_eq!(enter(&auth, &device, &owner).unwrap_err(), BAD_PASSKEY);
    assert!(call(&auth, "local", SecurityRequest::Status).is_err());
    assert_eq!(format!("{:?}", password("secret")), "[redacted]");
}

#[test]
fn authenticator_codes_guard_password_sign_in_and_work_once() {
    let (auth, owner) = fixture();
    call(&auth, &owner, SecurityRequest::StartAuthenticator).unwrap();
    // An unfinished setup must not lock anyone out.
    auth.login(OWNER, &PASSWORD).unwrap();
    let wrong = SecurityRequest::ConfirmAuthenticator { code: "x".into() };
    assert!(call(&auth, &owner, wrong).is_err());
    let (secret, codes) = enable(&auth, &owner);
    assert!(call(&auth, &owner, SecurityRequest::StartAuthenticator).is_err());

    // Nobody learns that a code is needed without the password.
    let error = auth.login(OWNER, &random_id()).unwrap_err();
    assert!(!needs_code(&error));
    assert_eq!(auth.login(OWNER, &PASSWORD).unwrap_err(), CODE_REQUIRED);
    assert!(needs_code(CODE_REQUIRED));
    let code = totp::current(&secret, now());
    let spaced = format!("{} {}", &code[..3], &code[3..]);
    auth.login_with_code(OWNER, &PASSWORD, &spaced).unwrap();
    assert_eq!(
        auth.login_with_code(OWNER, &PASSWORD, &code).unwrap_err(),
        BAD_CODE
    );

    let recovery = codes[0].to_uppercase();
    auth.login_with_code(OWNER, &PASSWORD, &recovery).unwrap();
    assert_eq!(
        auth.login_with_code(OWNER, &PASSWORD, &codes[0])
            .unwrap_err(),
        BAD_CODE
    );
    let fresh = call(&auth, &owner, SecurityRequest::RecoveryCodes).unwrap();
    assert_eq!(fresh["recoveryCodes"].as_array().unwrap().len(), 10);
    assert!(auth.login_with_code(OWNER, &PASSWORD, &codes[1]).is_err());

    // A passkey already verified the person.
    let device = Device::new(b"laptop");
    add(&auth, &owner, &device).unwrap();
    enter(&auth, &device, &owner).unwrap();

    let off = call(&auth, &owner, SecurityRequest::RemoveAuthenticator).unwrap();
    assert_eq!(off["authenticator"]["enabled"], false);
    assert_eq!(off["authenticator"]["recoveryCodesRemaining"], 0);
    auth.login(OWNER, &PASSWORD).unwrap();
}

#[test]
fn failed_codes_lock_the_app_but_not_recovery_codes() {
    let (auth, owner) = fixture();
    let (secret, codes) = enable(&auth, &owner);
    let at = 1_800_000_000;
    let good = totp::current(&secret, at);
    let bad = if good == "000000" { "000001" } else { "000000" };
    let attempt = |code: &str, at| {
        auth.write(|db| second_factor_at(db, &owner, code, at))
            .unwrap()
    };
    for _ in 1..MAX_FAILURES {
        assert_eq!(attempt(bad, at), Err(BAD_CODE));
    }
    assert_eq!(attempt(bad, at), Err(LOCKED));
    assert_eq!(attempt(&good, at), Err(LOCKED));
    assert_eq!(attempt(&codes[0], at), Ok(()));
    let later = at + LOCK_SECONDS;
    assert_eq!(attempt(&totp::current(&secret, later), later), Ok(()));
    // Failures through the public sign-in path are committed as well.
    auth.login_with_code(OWNER, &PASSWORD, "not-a-code")
        .unwrap_err();
    auth.login_with_code(OWNER, &PASSWORD, bad).unwrap_err();
    let failures: i64 = auth
        .lock()
        .unwrap()
        .query_row("SELECT failures FROM authenticators", [], |r| r.get(0))
        .unwrap();
    assert_eq!(failures, 1);
}

#[test]
fn accepting_an_invitation_needs_the_second_factor_and_keeps_the_link() {
    let (auth, _) = fixture();
    let first = auth.invite("studio", MEMBER, "editor").unwrap();
    let token = auth.accept(&first, "Member", MEMBER, &PASSWORD).unwrap();
    let member = auth.user(&token).unwrap().unwrap().id;
    let (secret, _) = enable(&auth, &member);
    let second = auth.invite("sandbox", MEMBER, "viewer").unwrap();
    assert_eq!(
        auth.accept(&second, "", MEMBER, &PASSWORD).unwrap_err(),
        CODE_REQUIRED
    );
    let code = totp::current(&secret, now());
    let token = auth
        .accept_with_code(&second, "", MEMBER, &PASSWORD, &code)
        .unwrap();
    assert_eq!(auth.user(&token).unwrap().unwrap().roles.len(), 2);
}

#[test]
fn secrets_are_hashed_and_settings_survive_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("auth.sqlite3");
    let auth = Auth::open(&path).unwrap();
    auth.setup("Operator", OWNER, &PASSWORD).unwrap();
    let owner = auth.owner_id().unwrap();
    // The CLI can run before any server has.
    assert!(call(&auth, &owner, LOCAL).is_err());
    let status = call(&auth, &owner, SecurityRequest::Status).unwrap();
    assert!(status["url"].is_null());
    auth.set_port(4141).unwrap();
    let device = Device::new(b"laptop");
    add(&auth, &owner, &device).unwrap();
    let (_, codes) = enable(&auth, &owner);
    drop(auth);
    let bytes = std::fs::read(&path).unwrap();
    for code in codes {
        let plain = recovery_code(&code);
        for text in [code.as_bytes(), plain.as_bytes()] {
            assert!(!bytes.windows(text.len()).any(|w| w == text));
        }
    }
    let auth = Auth::open(&path).unwrap();
    enter(&auth, &device, &owner).unwrap();
    assert_eq!(auth.login(OWNER, &PASSWORD).unwrap_err(), CODE_REQUIRED);
}

#[test]
fn a_public_address_has_its_own_passkeys() {
    const PUBLIC: &str = "https://factory.example.org";
    let (auth, owner) = fixture();
    let public = || SecurityRequest::PasskeyOptions {
        origin: Some(PUBLIC.into()),
    };
    let mut phone = Device::new(b"phone");
    (phone.origin, phone.rp) = (PUBLIC.into(), "factory.example.org".into());
    let save = |device: &Device, options: &Value| {
        let name = "Phone".into();
        let credential = device.create(options);
        call(
            &auth,
            &owner,
            SecurityRequest::AddPasskey { name, credential },
        )
    };
    // Nothing outside localhost works until the operator allows it.
    assert!(call(&auth, &owner, public()).is_err());
    assert!(auth.passkey_login_options(Some(PUBLIC)).is_err());
    assert!(add(&auth, &owner, &phone).is_err());

    for bad in [
        "http://factory.example.org",
        "factory.example.org",
        "https://factory.example.org:8443",
        "https://factory.example.org/app",
        "https://me@factory.example.org",
        "https://192.0.2.1",
        "https://localhost",
        "https://.org",
        "https://",
    ] {
        assert!(auth.set_passkey_address(bad).is_err(), "{bad}");
    }
    auth.set_passkey_address("https://Factory.example.org/")
        .unwrap();
    assert_eq!(auth.passkey_address().unwrap().as_deref(), Some(PUBLIC));

    let options = call(&auth, &owner, public()).unwrap();
    assert_eq!(options["publicKey"]["rp"]["id"], "factory.example.org");
    save(&phone, &options).unwrap();
    let sign_in = |device: &Device| {
        let options = auth.passkey_login_options(Some(PUBLIC)).unwrap();
        assert_eq!(options["publicKey"]["rpId"], "factory.example.org");
        let signed = serde_json::from_value(device.sign(&options, &owner)).unwrap();
        auth.login_with_passkey(&signed)
    };
    let token = sign_in(&phone).unwrap();
    assert_eq!(auth.user(&token).unwrap().unwrap().id, owner);

    // Neither site can present the other's relying party.
    phone.rp = "localhost".into();
    assert!(sign_in(&phone).is_err());
    (phone.origin, phone.rp) = (ORIGIN.into(), "factory.example.org".into());
    assert!(sign_in(&phone).is_err());
    phone.origin = "https://evil.example.org".into();
    assert!(sign_in(&phone).is_err());
    assert!(
        auth.passkey_login_options(Some("https://evil.example.org"))
            .is_err()
    );

    let laptop = Device::new(b"laptop");
    add(&auth, &owner, &laptop).unwrap();
    enter(&auth, &laptop, &owner).unwrap();
    phone.origin = PUBLIC.into();
    let options = auth.passkey_login_options(Some(PUBLIC)).unwrap();
    auth.remove_passkey_address().unwrap();
    let signed = serde_json::from_value(phone.sign(&options, &owner)).unwrap();
    assert!(auth.login_with_passkey(&signed).is_err());
    enter(&auth, &laptop, &owner).unwrap();
}
