//! Passkeys and authenticator apps. Every change belongs to one account, so
//! nobody, including the owner, can manage another member's sign-in methods.
use super::{Auth, Result, digest, random_id, session, storage, totp, verify, webauthn};
use rand::{RngCore, rngs::OsRng};
use rusqlite::{Connection, ErrorCode, OptionalExtension, params};
use serde_json::{Value, json};

// Add tables only. An older release ignores them after a rollback.
pub(super) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS passkeys(
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      credential_id BLOB NOT NULL UNIQUE, public_key BLOB NOT NULL, name TEXT NOT NULL,
      sign_count INTEGER NOT NULL, created INTEGER NOT NULL, last_used INTEGER
    );
    CREATE TABLE IF NOT EXISTS passkey_challenges(
      challenge_hash BLOB PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS authenticators(
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      secret BLOB NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      last_step INTEGER NOT NULL, failures INTEGER NOT NULL, locked_until INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS recovery_codes(
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash BLOB NOT NULL, PRIMARY KEY(user_id,code_hash)
    );
    CREATE TABLE IF NOT EXISTS server_address(
      id INTEGER PRIMARY KEY CHECK(id=1), port INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS passkey_address(
      id INTEGER PRIMARY KEY CHECK(id=1), host TEXT NOT NULL
    );";

const MAX_PASSKEYS: i64 = 20;
const CHALLENGE_SECONDS: i64 = 300;
const RECOVERY_CODES: usize = 10;
const MAX_FAILURES: i64 = 5;
const LOCK_SECONDS: i64 = 15 * 60;

const CODE_REQUIRED: &str = "Enter the code from your authenticator app or a recovery code.";
const BAD_CODE: &str = "Incorrect or already used code. Wait for the next one and try again.";
const LOCKED: &str =
    "Too many incorrect codes. Wait 15 minutes, or use a recovery code or a passkey.";
const BAD_PASSKEY: &str =
    "Factory does not recognize this passkey. Sign in with your password instead.";
const EXPIRED: &str = "This passkey request expired. Try again.";
const SIGN_IN: &str = "Sign in to an account to manage passkeys and authenticator apps.";

/// Tell clients to ask for a second factor without parsing prose.
pub fn needs_code(error: &str) -> bool {
    [CODE_REQUIRED, BAD_CODE, LOCKED].contains(&error)
}

/// Redacted in debug output and absent from the MCP schema.
#[derive(serde::Deserialize)]
pub struct Password(String);

impl std::fmt::Debug for Password {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[redacted]")
    }
}

#[derive(Clone, Debug, Default, serde::Deserialize, schemars::JsonSchema, clap::Subcommand)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum SecurityRequest {
    /// List your passkeys and authenticator status
    #[default]
    Status,
    /// Create a passkey in your browser. Prints the page to open
    // Other clients receive the WebAuthn creation options, valid once for 5 minutes.
    #[command(name = "add-passkey")]
    PasskeyOptions {
        /// The public passkey address from the session, or omit it for localhost.
        #[serde(default)]
        #[arg(skip)]
        origin: Option<String>,
    },
    /// Save the browser's response to passkey_options
    #[command(skip)]
    AddPasskey {
        name: String,
        credential: webauthn::Registration,
    },
    /// Rename one of your passkeys by ID
    RenamePasskey { id: String, name: String },
    /// Remove one of your passkeys by ID
    RemovePasskey { id: String },
    /// Get a QR code and key for an authenticator app. Confirm a code to turn it on
    StartAuthenticator,
    /// Turn on the authenticator with its current code. Prints recovery codes once
    ConfirmAuthenticator { code: String },
    /// Replace every recovery code. Prints the new ones once
    RecoveryCodes,
    /// Stop asking for authenticator codes and delete recovery codes
    RemoveAuthenticator,
}

impl SecurityRequest {
    /// Adding or removing a way to sign in needs more than an open session.
    fn needs_password(&self) -> bool {
        matches!(
            self,
            Self::PasskeyOptions { .. }
                | Self::RemovePasskey { .. }
                | Self::StartAuthenticator
                | Self::RecoveryCodes
                | Self::RemoveAuthenticator
        )
    }

    /// These accept a guessable secret. The HTTP server limits their rate.
    pub fn accepts_secret(&self) -> bool {
        self.needs_password() || matches!(self, Self::ConfirmAuthenticator { .. })
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// Passkeys belong to a whole host name, so accept nothing else in the address.
fn public_host(address: &str) -> Result<String> {
    let address = address.trim().to_ascii_lowercase();
    let host = address.strip_prefix("https://").unwrap_or_default();
    let host = host.strip_suffix('/').unwrap_or(host);
    let label = |label: &str| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    let named = host.rsplit('.').next().is_some_and(|top| {
        top.bytes().any(|b| b.is_ascii_alphabetic()) && host.contains('.') && host.len() <= 253
    });
    if !named || !host.split('.').all(label) {
        return Err(
            "Use an HTTPS address with a domain name and no port or path, such as https://factory.example.com."
                .into(),
        );
    }
    Ok(host.into())
}

fn check_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 60 || name.chars().any(char::is_control) {
        return Err("Name the passkey with up to 60 characters.".into());
    }
    Ok(name)
}

fn recovery_code(text: &str) -> String {
    text.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn replace_recovery_codes(db: &Connection, user: &str) -> Result<Vec<String>> {
    db.execute("DELETE FROM recovery_codes WHERE user_id=?1", [user])
        .map_err(storage)?;
    let mut codes = Vec::with_capacity(RECOVERY_CODES);
    while codes.len() < RECOVERY_CODES {
        let mut bytes = [0; 10];
        OsRng.fill_bytes(&mut bytes);
        let mut code = totp::base32(&bytes).to_ascii_lowercase();
        db.execute(
            "INSERT INTO recovery_codes(user_id,code_hash) VALUES(?1,?2)",
            params![user, digest(&code)],
        )
        .map_err(storage)?;
        for at in [12, 8, 4] {
            code.insert(at, '-');
        }
        codes.push(code);
    }
    Ok(codes)
}

/// The inner error is a rejected code. Return it from a committed transaction
/// so the failure is counted.
pub(super) fn second_factor(
    db: &Connection,
    user: &str,
    code: &str,
) -> Result<std::result::Result<(), &'static str>> {
    second_factor_at(db, user, code, now())
}

fn second_factor_at(
    db: &Connection,
    user: &str,
    code: &str,
    now: i64,
) -> Result<std::result::Result<(), &'static str>> {
    let found = db
        .query_row(
            "SELECT secret,last_step,failures,locked_until FROM authenticators
             WHERE user_id=?1 AND enabled=1",
            [user],
            |r| {
                Ok((
                    r.get::<_, Vec<u8>>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()
        .map_err(storage)?;
    let Some((secret, last, failures, locked)) = found else {
        return Ok(Ok(()));
    };
    let code = recovery_code(code);
    if code.is_empty() {
        return Ok(Err(CODE_REQUIRED));
    }
    // Recovery codes carry 80 random bits, so a lock need not cover them.
    if code.len() != 6 {
        let used = db
            .execute(
                "DELETE FROM recovery_codes WHERE user_id=?1 AND code_hash=?2",
                params![user, digest(&code)],
            )
            .map_err(storage)?;
        return Ok(if used == 1 { Ok(()) } else { Err(BAD_CODE) });
    }
    if locked > now {
        return Ok(Err(LOCKED));
    }
    if let Some(step) = totp::matches(&secret, &code, now, last) {
        db.execute(
            "UPDATE authenticators SET last_step=?2,failures=0,locked_until=0 WHERE user_id=?1",
            params![user, step],
        )
        .map_err(storage)?;
        return Ok(Ok(()));
    }
    let lock = failures + 1 >= MAX_FAILURES;
    db.execute(
        "UPDATE authenticators SET failures=?2,locked_until=?3 WHERE user_id=?1",
        params![
            user,
            if lock { 0 } else { failures + 1 },
            if lock { now + LOCK_SECONDS } else { 0 }
        ],
    )
    .map_err(storage)?;
    Ok(Err(if lock { LOCKED } else { BAD_CODE }))
}

impl Auth {
    /// Passkeys are bound to the address people open, so the server records it.
    /// Only one server runs per project.
    pub fn set_port(&self, port: u16) -> Result<()> {
        self.lock()?
            .execute(
                "INSERT INTO server_address(id,port) VALUES(1,?1)
                 ON CONFLICT(id) DO UPDATE SET port=excluded.port",
                [port],
            )
            .map_err(storage)?;
        Ok(())
    }

    fn origin(db: &Connection) -> Result<Option<String>> {
        Ok(db
            .query_row("SELECT port FROM server_address", [], |r| {
                r.get::<_, u16>(0)
            })
            .optional()
            .map_err(storage)?
            .map(|port| format!("http://{}:{port}", webauthn::RP_ID)))
    }

    /// Localhost always comes first.
    fn passkey_sites(&self) -> Result<Vec<webauthn::Site>> {
        let origin = Self::origin(&*self.lock()?)?.ok_or("Start factory serve to use passkeys.")?;
        let mut sites = vec![webauthn::Site {
            origin,
            rp: webauthn::RP_ID.into(),
        }];
        if let Some(host) = self.passkey_host()? {
            sites.push(webauthn::Site {
                origin: format!("https://{host}"),
                rp: host,
            });
        }
        Ok(sites)
    }

    fn passkey_site(&self, origin: Option<&str>) -> Result<webauthn::Site> {
        let mut sites = self.passkey_sites()?.into_iter();
        match origin {
            None => sites.next(),
            Some(origin) => sites.find(|site| site.origin == origin),
        }
        .ok_or_else(|| "This server does not accept passkeys at that address.".into())
    }

    fn passkey_host(&self) -> Result<Option<String>> {
        self.lock()?
            .query_row("SELECT host FROM passkey_address", [], |r| r.get(0))
            .optional()
            .map_err(storage)
    }

    /// The public HTTPS origin where passkeys also work.
    pub fn passkey_address(&self) -> Result<Option<String>> {
        Ok(self.passkey_host()?.map(|host| format!("https://{host}")))
    }

    /// Whoever sets this decides which site can ask for passkeys, so only the
    /// host CLI calls it.
    pub fn set_passkey_address(&self, address: &str) -> Result<()> {
        let host = public_host(address)?;
        self.lock()?
            .execute(
                "INSERT INTO passkey_address(id,host) VALUES(1,?1)
                 ON CONFLICT(id) DO UPDATE SET host=excluded.host",
                [host],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub fn remove_passkey_address(&self) -> Result<()> {
        self.lock()?
            .execute("DELETE FROM passkey_address", [])
            .map_err(storage)?;
        Ok(())
    }

    pub fn has_passkeys(&self) -> Result<bool> {
        self.lock()?
            .query_row("SELECT EXISTS(SELECT 1 FROM passkeys)", [], |r| r.get(0))
            .map_err(storage)
    }

    pub(crate) fn owner_id(&self) -> Result<String> {
        self.lock()?
            .query_row("SELECT id FROM users WHERE owner=1", [], |r| r.get(0))
            .optional()
            .map_err(storage)?
            .ok_or_else(|| SIGN_IN.into())
    }

    fn issue_challenge(db: &Connection, user: Option<&str>) -> Result<String> {
        let mut challenge = [0; 32];
        OsRng.fill_bytes(&mut challenge);
        db.execute(
            "DELETE FROM passkey_challenges WHERE expires <= unixepoch()",
            [],
        )
        .map_err(storage)?;
        let encoded = webauthn::encode(&challenge);
        db.execute(
            "INSERT INTO passkey_challenges(challenge_hash,user_id,expires)
             VALUES(?1,?2,unixepoch()+?3)",
            params![digest(&encoded), user, CHALLENGE_SECONDS],
        )
        .map_err(storage)?;
        Ok(encoded)
    }

    // Spend the challenge in its own transaction, before checking a signature.
    // A rejected response cannot be tried again.
    fn spend_challenge(&self, challenge: &[u8], user: Option<&str>) -> Result<()> {
        let spent = self
            .lock()?
            .execute(
                "DELETE FROM passkey_challenges
                 WHERE challenge_hash=?1 AND user_id IS ?2 AND expires>unixepoch()",
                params![digest(&webauthn::encode(challenge)), user],
            )
            .map_err(storage)?;
        if spent == 1 {
            Ok(())
        } else {
            Err(EXPIRED.into())
        }
    }

    /// Options for navigator.credentials.get(). They name no account.
    pub fn passkey_login_options(&self, origin: Option<&str>) -> Result<Value> {
        let site = self.passkey_site(origin)?;
        let challenge = self.write(|db| Self::issue_challenge(db, None))?;
        Ok(json!({"publicKey":{
            "challenge": challenge,
            "rpId": site.rp,
            "allowCredentials": [],
            "userVerification": "required",
            "timeout": CHALLENGE_SECONDS * 1000,
        }}))
    }

    /// A passkey proves possession and a fingerprint, face or PIN. It replaces
    /// both the password and the authenticator code.
    pub fn login_with_passkey(&self, input: &webauthn::Assertion) -> Result<String> {
        let presented = webauthn::present(input, &self.passkey_sites()?)?;
        self.spend_challenge(&presented.challenge, None)?;
        let found = self
            .lock()?
            .query_row(
                "SELECT id,user_id,public_key FROM passkeys WHERE credential_id=?1",
                [&presented.id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Vec<u8>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(storage)?;
        let (id, user, key) = found.ok_or(BAD_PASSKEY)?;
        if presented
            .user
            .as_ref()
            .is_some_and(|handle| hex::encode(handle) != user)
            || !presented.signed_by(&key)
        {
            return Err(BAD_PASSKEY.into());
        }
        self.write(|db| {
            // Synced passkeys always report zero. Any other counter must grow,
            // or a copied security key is in use. This also rechecks removal.
            let count = db
                .execute(
                    "UPDATE passkeys SET sign_count=?2,last_used=unixepoch()
                     WHERE id=?1 AND (sign_count<?2 OR (sign_count=0 AND ?2=0))",
                    params![id, presented.count],
                )
                .map_err(storage)?;
            if count != 1 {
                return Err(BAD_PASSKEY.into());
            }
            session(db, &user)
        })
    }

    fn check_password(&self, user: &str, password: Option<&Password>) -> Result<()> {
        let password = password.ok_or("Enter your password to change how you sign in.")?;
        let hash: String = self
            .lock()?
            .query_row("SELECT password_hash FROM users WHERE id=?1", [user], |r| {
                r.get(0)
            })
            .optional()
            .map_err(storage)?
            .ok_or(SIGN_IN)?;
        if verify(&password.0, &hash) {
            Ok(())
        } else {
            Err("Incorrect password.".into())
        }
    }

    /// `verified` means this request already proved the password, as local CLI
    /// and MCP processes do through their environment.
    pub(crate) fn security(
        &self,
        user: &str,
        request: SecurityRequest,
        password: Option<&Password>,
        verified: bool,
        expected_account: Option<&str>,
    ) -> Result<Value> {
        if user == "local" {
            return Err(SIGN_IN.into());
        }
        if expected_account.is_some_and(|expected| expected != user) {
            return Err("Your account changed. Reopen Factory before saving.".into());
        }
        if !verified && request.needs_password() {
            self.check_password(user, password)?;
        }
        match request {
            SecurityRequest::Status => {}
            SecurityRequest::PasskeyOptions { origin } => {
                return self.passkey_options(user, origin.as_deref());
            }
            SecurityRequest::AddPasskey { name, credential } => {
                self.add_passkey(user, &name, &credential)?
            }
            SecurityRequest::RenamePasskey { id, name } => {
                let name = check_name(&name)?;
                let changed = self
                    .lock()?
                    .execute(
                        "UPDATE passkeys SET name=?3 WHERE id=?1 AND user_id=?2",
                        params![id, user, name],
                    )
                    .map_err(storage)?;
                if changed != 1 {
                    return Err("Passkey not found in your account.".into());
                }
            }
            SecurityRequest::RemovePasskey { id } => {
                let removed = self
                    .lock()?
                    .execute(
                        "DELETE FROM passkeys WHERE id=?1 AND user_id=?2",
                        params![id, user],
                    )
                    .map_err(storage)?;
                if removed != 1 {
                    return Err("Passkey not found in your account.".into());
                }
            }
            SecurityRequest::StartAuthenticator => return self.start_authenticator(user),
            SecurityRequest::ConfirmAuthenticator { code } => {
                let codes = self.confirm_authenticator(user, &code)?;
                return self.with_codes(user, codes);
            }
            SecurityRequest::RecoveryCodes => {
                let codes = self.write(|db| {
                    if !Self::authenticator_enabled(db, user)? {
                        return Err("Set up an authenticator app first.".into());
                    }
                    replace_recovery_codes(db, user)
                })?;
                return self.with_codes(user, codes);
            }
            SecurityRequest::RemoveAuthenticator => self.write(|db| {
                db.execute("DELETE FROM recovery_codes WHERE user_id=?1", [user])
                    .map_err(storage)?;
                db.execute("DELETE FROM authenticators WHERE user_id=?1", [user])
                    .map_err(storage)?;
                Ok(())
            })?,
        }
        self.security_status(user)
    }

    fn with_codes(&self, user: &str, codes: Vec<String>) -> Result<Value> {
        let mut status = self.security_status(user)?;
        status["recoveryCodes"] = json!(codes);
        Ok(status)
    }

    fn security_status(&self, user: &str) -> Result<Value> {
        let mut db = self.lock()?;
        let tx = db.transaction().map_err(storage)?;
        let passkeys = tx
            .prepare(
                "SELECT id,name,created,last_used FROM passkeys
                 WHERE user_id=?1 ORDER BY created,rowid",
            )
            .map_err(storage)?
            .query_map([user], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "name": r.get::<_, String>(1)?,
                    "created": r.get::<_, i64>(2)?,
                    "lastUsed": r.get::<_, Option<i64>>(3)?,
                }))
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        let remaining: i64 = tx
            .query_row(
                "SELECT count(*) FROM recovery_codes WHERE user_id=?1",
                [user],
                |r| r.get(0),
            )
            .map_err(storage)?;
        let url = Self::origin(&tx)?.map(|origin| origin + "/#security");
        Ok(json!({
            "id": user,
            "passkeys": passkeys,
            "authenticator": {
                "enabled": Self::authenticator_enabled(&tx, user)?,
                "recoveryCodesRemaining": remaining,
            },
            "url": url,
        }))
    }

    fn passkey_options(&self, user: &str, origin: Option<&str>) -> Result<Value> {
        let site = self.passkey_site(origin)?;
        self.write(|db| {
            let (name, email): (String, String) = db
                .query_row("SELECT name,email FROM users WHERE id=?1", [user], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .optional()
                .map_err(storage)?
                .ok_or(SIGN_IN)?;
            let existing = db
                .prepare("SELECT credential_id FROM passkeys WHERE user_id=?1")
                .map_err(storage)?
                .query_map([user], |r| r.get::<_, Vec<u8>>(0))
                .map_err(storage)?
                .map(|id| id.map(|id| json!({"type":"public-key","id":webauthn::encode(&id)})))
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(storage)?;
            if existing.len() as i64 >= MAX_PASSKEYS {
                return Err("Remove a passkey before adding another.".into());
            }
            let handle = hex::decode(user).map_err(|_| SIGN_IN)?;
            Ok(json!({"publicKey":{
                "rp": {"id": site.rp, "name": "Factory"},
                "user": {"id": webauthn::encode(&handle), "name": email, "displayName": name},
                "challenge": Self::issue_challenge(db, Some(user))?,
                "pubKeyCredParams": webauthn::ALGORITHMS
                    .map(|alg| json!({"type":"public-key","alg":alg})),
                "excludeCredentials": existing,
                "authenticatorSelection": {
                    "residentKey": "required",
                    "requireResidentKey": true,
                    "userVerification": "required",
                },
                "attestation": "none",
                "timeout": CHALLENGE_SECONDS * 1000,
            }}))
        })
    }

    fn add_passkey(
        &self,
        user: &str,
        name: &str,
        credential: &webauthn::Registration,
    ) -> Result<()> {
        let name = check_name(name)?;
        let new = webauthn::register(credential, &self.passkey_sites()?)?;
        self.spend_challenge(&new.challenge, Some(user))?;
        self.write(|db| {
            let result = db.execute(
                "INSERT INTO passkeys(id,user_id,credential_id,public_key,name,sign_count,created)
                 SELECT ?1,?2,?3,?4,?5,?6,unixepoch()
                 WHERE (SELECT count(*) FROM passkeys WHERE user_id=?2)<?7",
                params![
                    random_id(),
                    user,
                    new.id,
                    new.public_key,
                    name,
                    new.count,
                    MAX_PASSKEYS
                ],
            );
            match result {
                Ok(1) => Ok(()),
                Ok(_) => Err("Remove a passkey before adding another.".into()),
                Err(e) if e.sqlite_error_code() == Some(ErrorCode::ConstraintViolation) => {
                    Err("This passkey is already registered.".into())
                }
                Err(e) => Err(storage(e)),
            }
        })
    }

    fn authenticator_enabled(db: &Connection, user: &str) -> Result<bool> {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM authenticators WHERE user_id=?1 AND enabled=1)",
            [user],
            |r| r.get(0),
        )
        .map_err(storage)
    }

    fn start_authenticator(&self, user: &str) -> Result<Value> {
        let secret = totp::secret();
        let email = self.write(|db| {
            let email: String = db
                .query_row("SELECT email FROM users WHERE id=?1", [user], |r| r.get(0))
                .optional()
                .map_err(storage)?
                .ok_or(SIGN_IN)?;
            // Restart an unfinished setup, but never replace a working app.
            let started = db
                .execute(
                    "INSERT INTO authenticators(user_id,secret,enabled,last_step,failures,locked_until)
                     VALUES(?1,?2,0,0,0,0)
                     ON CONFLICT(user_id) DO UPDATE SET secret=excluded.secret WHERE enabled=0",
                    params![user, secret],
                )
                .map_err(storage)?;
            if started != 1 {
                return Err("Remove your current authenticator app before adding another.".into());
            }
            Ok(email)
        })?;
        let uri = totp::uri(&secret, &email);
        Ok(json!({"secret":totp::base32(&secret),"uri":uri,"qr":totp::image(&uri)?}))
    }

    fn confirm_authenticator(&self, user: &str, code: &str) -> Result<Vec<String>> {
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        self.write(|db| {
            let secret: Vec<u8> = db
                .query_row(
                    "SELECT secret FROM authenticators WHERE user_id=?1 AND enabled=0",
                    [user],
                    |r| r.get(0),
                )
                .optional()
                .map_err(storage)?
                .ok_or("Start authenticator setup first.")?;
            let step = totp::matches(&secret, &code, now(), 0).ok_or(
                "Incorrect code. Check that your phone sets its time automatically and try again.",
            )?;
            db.execute(
                "UPDATE authenticators SET enabled=1,last_step=?2 WHERE user_id=?1",
                params![user, step],
            )
            .map_err(storage)?;
            replace_recovery_codes(db, user)
        })
    }
}

#[cfg(test)]
mod tests;
