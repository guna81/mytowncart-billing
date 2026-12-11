// SPDX-License-Identifier: Apache-2.0
//! Ephemeral loopback HTTP listener (RFC 8252) for desktop OAuth 2.1 + PKCE SSO.
//!
//! Binds strictly to `127.0.0.1:0` so the OS picks a free port, accepts a single
//! `GET /callback?...` redirect from the system browser, responds with a clean
//! HTML page, and shuts down immediately. Any new session cancels the previous
//! one so repeated clicks never leak threads or sockets.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

const CALLBACK_PATH: &str = "/callback";
const WAIT_TIMEOUT: Duration = Duration::from_secs(300);
const POLL_SLICE: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackStart {
    pub session_id: String,
    pub redirect_uri: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackCallback {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

struct ActiveSession {
    id: String,
    cancelled: Arc<AtomicBool>,
    server: Arc<tiny_http::Server>,
    receiver: Mutex<Option<mpsc::Receiver<Result<OAuthLoopbackCallback, String>>>>,
}

#[derive(Default)]
pub struct OAuthLoopbackManager {
    next_id: AtomicU64,
    active: Mutex<Option<Arc<ActiveSession>>>,
}

impl ActiveSession {
    /// Stop the listener now instead of at its next poll.
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.server.unblock();
    }
}

impl OAuthLoopbackManager {
    pub fn start(&self) -> Result<OAuthLoopbackStart, String> {
        let server = tiny_http::Server::http("127.0.0.1:0")
            .map(Arc::new)
            .map_err(|e| format!("Could not start local sign-in listener: {e}"))?;
        let addr = server
            .server_addr()
            .to_ip()
            .ok_or_else(|| "Could not determine local sign-in port".to_string())?;
        let redirect_uri = format!("http://127.0.0.1:{}{CALLBACK_PATH}", addr.port());

        let id = format!("oauth_{}", self.next_id.fetch_add(1, Ordering::SeqCst) + 1);
        let cancelled = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel();

        let session = Arc::new(ActiveSession {
            id: id.clone(),
            cancelled: cancelled.clone(),
            server: server.clone(),
            receiver: Mutex::new(Some(rx)),
        });

        {
            let mut guard = self
                .active
                .lock()
                .map_err(|_| "Sign-in listener state unavailable".to_string())?;
            if let Some(prev) = guard.replace(session) {
                prev.cancel();
            }
        }

        std::thread::spawn(move || {
            let result = wait_for_callback(&server, &cancelled, WAIT_TIMEOUT);
            let _ = tx.send(result);
        });

        Ok(OAuthLoopbackStart {
            session_id: id,
            redirect_uri,
        })
    }

    pub fn take_receiver(
        &self,
        session_id: &str,
    ) -> Result<mpsc::Receiver<Result<OAuthLoopbackCallback, String>>, String> {
        let session = {
            let guard = self
                .active
                .lock()
                .map_err(|_| "Sign-in listener state unavailable".to_string())?;
            match guard.as_ref() {
                Some(s) if s.id == session_id => s.clone(),
                _ => return Err("Sign-in session was cancelled or superseded.".into()),
            }
        };
        let mut rx_guard = session
            .receiver
            .lock()
            .map_err(|_| "Sign-in receiver unavailable".to_string())?;
        rx_guard
            .take()
            .ok_or_else(|| "Sign-in session is already being awaited.".into())
    }

    pub fn cancel(&self, session_id: &str) {
        if let Ok(mut guard) = self.active.lock() {
            if let Some(s) = guard.as_ref() {
                if s.id == session_id {
                    s.cancel();
                    *guard = None;
                }
            }
        }
    }

    pub fn clear_if_current(&self, session_id: &str) {
        if let Ok(mut guard) = self.active.lock() {
            if guard.as_ref().is_some_and(|s| s.id == session_id) {
                *guard = None;
            }
        }
    }
}

fn wait_for_callback(
    server: &tiny_http::Server,
    cancelled: &AtomicBool,
    timeout: Duration,
) -> Result<OAuthLoopbackCallback, String> {
    let deadline = Instant::now() + timeout;
    loop {
        if cancelled.load(Ordering::SeqCst) {
            return Err("Sign-in was cancelled.".into());
        }
        if Instant::now() >= deadline {
            return Err("Sign-in timed out. Please try again.".into());
        }
        match server.recv_timeout(POLL_SLICE) {
            Ok(Some(req)) => {
                if req.method() != &tiny_http::Method::Get {
                    let _ = req.respond(html_response(405, "Method Not Allowed"));
                    continue;
                }
                let url = req.url().to_string();
                let (path, query) = match url.split_once('?') {
                    Some((p, q)) => (p, q),
                    None => (url.as_str(), ""),
                };
                if path != CALLBACK_PATH {
                    let _ = req.respond(html_response(404, "Not Found"));
                    continue;
                }
                let parsed = parse_query(query);
                let ok = parsed.error.is_none() && parsed.code.is_some();
                let page = if ok {
                    success_html()
                } else {
                    error_html(
                        parsed
                            .error_description
                            .as_deref()
                            .or(parsed.error.as_deref())
                            .unwrap_or("Sign-in did not complete."),
                    )
                };
                let _ = req.respond(html_response(200, &page));
                return Ok(parsed);
            }
            Ok(None) => continue,
            Err(e) => return Err(format!("Local sign-in listener error: {e}")),
        }
    }
}

fn html_response(status: u16, body: &str) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    let mut resp = tiny_http::Response::from_string(body.to_string()).with_status_code(status);
    if let Ok(h) = tiny_http::Header::from_bytes("Content-Type", "text/html; charset=utf-8") {
        resp.add_header(h);
    }
    if let Ok(h) = tiny_http::Header::from_bytes("Cache-Control", "no-store") {
        resp.add_header(h);
    }
    resp
}

fn success_html() -> String {
    r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>MyTownCart Billing</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f3f4f6;color:#111827;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}main{background:#fff;padding:2rem;border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,.1);max-width:400px;text-align:center}h1{font-size:1.25rem;margin:0 0 .5rem}p{color:#4b5563;font-size:.95rem;margin:0}</style>
</head>
<body><main><h1>Connected to MyTownCart</h1><p>You can close this tab and return to MyTownCart Billing.</p></main></body>
</html>"#.to_string()
}

fn error_html(detail: &str) -> String {
    let safe = escape_html(detail);
    format!(
        r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>MyTownCart Billing</title>
<style>body{{font-family:system-ui,-apple-system,sans-serif;background:#f3f4f6;color:#111827;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}}main{{background:#fff;padding:2rem;border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,.1);max-width:400px;text-align:center}}h1{{font-size:1.25rem;margin:0 0 .5rem;color:#b91c1c}}p{{color:#4b5563;font-size:.95rem;margin:0}}</style>
</head>
<body><main><h1>Sign-in was not completed</h1><p>{safe}</p></main></body>
</html>"#
    )
}

fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn parse_query(query: &str) -> OAuthLoopbackCallback {
    let mut out = OAuthLoopbackCallback {
        code: None,
        state: None,
        error: None,
        error_description: None,
    };
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (raw_k, raw_v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        let key = percent_decode(raw_k);
        let val = percent_decode(raw_v);
        match key.as_str() {
            "code" if !val.is_empty() => out.code = Some(val),
            "state" if !val.is_empty() => out.state = Some(val),
            "error" if !val.is_empty() => out.error = Some(val),
            "error_description" if !val.is_empty() => out.error_description = Some(val),
            _ => {}
        }
    }
    out
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                    out.push((hi << 4) | lo);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_callback_query_and_decodes_values() {
        let cb = parse_query("code=abc%20123&state=xyz_1&error_description=User+denied+access");
        assert_eq!(cb.code.as_deref(), Some("abc 123"));
        assert_eq!(cb.state.as_deref(), Some("xyz_1"));
        assert_eq!(cb.error_description.as_deref(), Some("User denied access"));
        assert_eq!(cb.error, None);
    }

    #[test]
    fn loopback_receives_code_and_ignores_favicon() {
        let mgr = OAuthLoopbackManager::default();
        let started = mgr.start().expect("start loopback");
        assert!(started.redirect_uri.starts_with("http://127.0.0.1:"));
        assert!(started.redirect_uri.ends_with("/callback"));

        let rx = mgr.take_receiver(&started.session_id).expect("receiver");
        let base = started.redirect_uri.trim_end_matches("/callback").to_string();

        // Hit an unrelated path first; the server should ignore it and stay alive.
        let client = reqwest::blocking::Client::new();
        let r404 = client.get(format!("{base}/favicon.ico")).send().expect("favicon");
        assert_eq!(r404.status().as_u16(), 404);

        // Now deliver the real OAuth callback.
        let r200 = client
            .get(format!("{}/callback?code=code_99&state=st_42", base))
            .send()
            .expect("callback");
        assert_eq!(r200.status().as_u16(), 200);

        let cb = rx.recv().expect("channel").expect("callback result");
        assert_eq!(cb.code.as_deref(), Some("code_99"));
        assert_eq!(cb.state.as_deref(), Some("st_42"));
    }

    #[test]
    fn cancel_unblocks_waiting_session() {
        let mgr = OAuthLoopbackManager::default();
        let started = mgr.start().expect("start");
        let rx = mgr.take_receiver(&started.session_id).expect("receiver");
        mgr.cancel(&started.session_id);
        // Generous bound for loaded CI runners; cancel unblocks the listener at once.
        let res = rx.recv_timeout(Duration::from_secs(10)).expect("recv");
        assert!(res.is_err());
    }
}
