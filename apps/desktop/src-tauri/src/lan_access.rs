//! Who may call the LAN server: whoever knows the password the owner set.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::{auth, sync};

const SETTING: &str = "lan.password";
const MAX_FAILURES: u32 = 10;
const LOCKOUT: Duration = Duration::from_secs(60);

#[derive(Debug, PartialEq)]
pub enum Check {
    Ok,
    Wrong,
    Locked,
}

pub struct Access {
    hash: String,
    /// The password once it has been verified, so it is not re-hashed per request.
    verified: Mutex<Option<String>>,
    failures: Mutex<(u32, Option<Instant>)>,
}

fn same(a: &str, b: &str) -> bool {
    !b.is_empty() && a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

impl Access {
    pub fn new(hash: String) -> Self {
        Self { hash, verified: Mutex::new(None), failures: Mutex::new((0, None)) }
    }

    pub fn check(&self, provided: &str) -> Check {
        if provided.is_empty() {
            return Check::Wrong;
        }
        let mut verified = self.verified.lock().unwrap_or_else(|e| e.into_inner());
        if verified.as_deref().is_some_and(|known| same(provided, known)) {
            return Check::Ok;
        }
        // Guessing protection: a phone that already signed in is unaffected above.
        let mut failures = self.failures.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(until) = failures.1 {
            if Instant::now() < until {
                return Check::Locked;
            }
            *failures = (0, None);
        }
        if auth::verify_pin_hash(provided, &self.hash) {
            *verified = Some(provided.to_string());
            *failures = (0, None);
            return Check::Ok;
        }
        failures.0 += 1;
        if failures.0 >= MAX_FAILURES {
            failures.1 = Some(Instant::now() + LOCKOUT);
        }
        Check::Wrong
    }
}

/// Sent as an HTTP header, so printable ASCII only.
fn validate(password: &str) -> Result<(), String> {
    if (8..=64).contains(&password.len()) && password.bytes().all(|b| b.is_ascii_graphic()) {
        Ok(())
    } else {
        Err("Password must be 8 to 64 characters: English letters, numbers or symbols, no spaces".to_string())
    }
}

pub fn stored_hash(conn: &rusqlite::Connection) -> Result<Option<String>, String> {
    Ok(sync::get_setting(conn, SETTING)?.and_then(|json| serde_json::from_str::<String>(&json).ok()))
}

pub fn set_password(conn: &rusqlite::Connection, password: &str) -> Result<(), String> {
    validate(password)?;
    let value = serde_json::to_string(&auth::hash_pin(password)?).map_err(|e| e.to_string())?;
    sync::set_setting(conn, SETTING, Some(value))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_is_checked_and_guessing_is_locked_out() {
        let access = Access::new(auth::hash_pin("shop-pass-1").unwrap());
        assert_eq!(access.check("shop-pass-1"), Check::Ok);
        for _ in 0..MAX_FAILURES {
            assert_eq!(access.check("guess"), Check::Wrong);
        }
        assert_eq!(access.check("guess"), Check::Locked);
        // The phone that already signed in keeps working.
        assert_eq!(access.check("shop-pass-1"), Check::Ok);
    }

    #[test]
    fn an_empty_password_is_never_accepted() {
        let access = Access::new(auth::hash_pin("shop-pass-1").unwrap());
        assert_eq!(access.check(""), Check::Wrong);
    }

    #[test]
    fn short_or_spaced_passwords_are_refused() {
        assert!(validate("short").is_err());
        assert!(validate("has a space").is_err());
        assert!(validate("good-pass1").is_ok());
    }
}
