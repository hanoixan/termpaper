//! The dev harness's wire, shared by the harness (harness/src-tauri) and Termpaper's `dev-harness`
//! feature (src-tauri/src/dev_harness.rs): JSON-RPC 2.0 over a WebSocket on 127.0.0.1.
//!
//! The harness listens on a random free port of 127.0.0.1 and starts Termpaper with the address
//! (`ENV_URL`) and a random token (`ENV_TOKEN`). Neither end ever sends the token: each proves it
//! holds it. Termpaper's upgrade request carries a random nonce, and the harness's 101 response carries
//! HMAC-SHA256(token, "harness:" + that nonce) and a nonce of its own; Termpaper drops a connection
//! whose proof is wrong, so a listener that is not the harness learns nothing and gets nothing. Its
//! first message then proves it holds the token too, HMAC-SHA256(token, "termpaper:" + the harness's
//! nonce), and the harness drops a connection without it. Both ends then send requests, responses and
//! notifications as JSON-RPC 2.0 text messages, through a `Peer`. Loopback TCP needs no privileges on any platform, and a bind to
//! 127.0.0.1 brings no firewall prompt on Windows.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tungstenite::protocol::WebSocketConfig;
use tungstenite::{Message, WebSocket};

/// The harness's address (`ws://127.0.0.1:PORT/`), set in the environment of the Termpaper it starts.
pub const ENV_URL: &str = "TERMPAPER_DEV_HARNESS";
/// The run's token, set beside `ENV_URL`.
pub const ENV_TOKEN: &str = "TERMPAPER_DEV_HARNESS_TOKEN";
/// `1`: Termpaper's windows open without the focus and are never activated (the harness's own test).
pub const ENV_UNFOCUSED: &str = "TERMPAPER_DEV_HARNESS_UNFOCUSED";
/// Where Termpaper's main window opens: `x,y,width,height`, in logical pixels.
pub const ENV_BOUNDS: &str = "TERMPAPER_DEV_HARNESS_BOUNDS";

/// The WebView2 DevTools port Termpaper's windows open (Windows), for the harness's heap checks.
pub const ENV_DEVTOOLS_PORT: &str = "TERMPAPER_DEV_HARNESS_DEVTOOLS_PORT";

/// Every variable above: a pane's shell gets none of them.
pub const ENV_ALL: [&str; 5] = [
    ENV_URL,
    ENV_TOKEN,
    ENV_UNFOCUSED,
    ENV_BOUNDS,
    ENV_DEVTOOLS_PORT,
];

/// The token's length in bytes (64 hex digits).
pub const TOKEN_BYTES: usize = 32;

/// The largest message either end takes: a capture of a large window, as Base64 PNG, fits.
pub const MAX_MESSAGE: usize = 64 << 20;

/// How long an idle pump sleeps between its looks at the socket and at what is queued, at most: the
/// latency of a send. A busy one does not sleep.
const IDLE_SLICE: Duration = Duration::from_millis(5);

/// JSON-RPC 2.0's error codes, and the harness's own (-32000 and below).
pub mod code {
    pub const PARSE_ERROR: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL: i64 = -32603;
    /// No response came in time.
    pub const TIMEOUT: i64 = -32000;
    /// The connection closed before the response.
    pub const CLOSED: i64 = -32001;
    /// The method ran and failed.
    pub const FAILED: i64 = -32002;
    /// The page that was to answer went before it did (its window's page reloaded).
    pub const PAGE_GONE: i64 = -32003;
}

/// A JSON-RPC error object.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        RpcError {
            code,
            message: message.into(),
            data: None,
        }
    }

    /// The method ran and failed, saying why.
    pub fn failed(message: impl Into<String>) -> Self {
        Self::new(code::FAILED, message)
    }

    pub fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(code::INVALID_PARAMS, message)
    }

    pub fn method_not_found(method: &str) -> Self {
        Self::new(code::METHOD_NOT_FOUND, format!("no method {method}"))
    }
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}

impl std::error::Error for RpcError {}

impl From<String> for RpcError {
    fn from(message: String) -> Self {
        RpcError::failed(message)
    }
}

impl From<&str> for RpcError {
    fn from(message: &str) -> Self {
        RpcError::failed(message)
    }
}

/// One JSON-RPC 2.0 message, as either end receives it.
#[derive(Clone, Debug, PartialEq)]
pub enum Incoming {
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
    Response {
        id: Value,
        result: Result<Value, RpcError>,
    },
}

/// Reads one message. A batch is not taken (neither end sends one). Params left out are `null`.
pub fn parse(text: &str) -> Result<Incoming, RpcError> {
    let value: Value = serde_json::from_str(text)
        .map_err(|e| RpcError::new(code::PARSE_ERROR, format!("not JSON: {e}")))?;
    let invalid = |why: &str| RpcError::new(code::INVALID_REQUEST, why.to_string());
    let object = value
        .as_object()
        .ok_or_else(|| invalid("not a JSON-RPC object"))?;
    if object.get("jsonrpc") != Some(&json!("2.0")) {
        return Err(invalid("not JSON-RPC 2.0"));
    }
    let id = object.get("id").cloned();
    if let Some(method) = object.get("method") {
        let method = method
            .as_str()
            .ok_or_else(|| invalid("the method is not a string"))?
            .to_string();
        let params = object.get("params").cloned().unwrap_or(Value::Null);
        if !(params.is_null() || params.is_object() || params.is_array()) {
            return Err(invalid("params are neither an object nor an array"));
        }
        return Ok(match id {
            Some(id) => Incoming::Request { id, method, params },
            None => Incoming::Notification { method, params },
        });
    }
    let id = id.ok_or_else(|| invalid("neither a method nor an id"))?;
    let result = match (object.get("result"), object.get("error")) {
        (Some(result), None) => Ok(result.clone()),
        (None, Some(error)) => Err(serde_json::from_value::<RpcError>(error.clone())
            .map_err(|_| invalid("an error that is not a JSON-RPC error object"))?),
        _ => return Err(invalid("a response needs a result or an error, not both")),
    };
    Ok(Incoming::Response { id, result })
}

pub fn request(id: u64, method: &str, params: &Value) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string()
}

pub fn notification(method: &str, params: &Value) -> String {
    json!({ "jsonrpc": "2.0", "method": method, "params": params }).to_string()
}

pub fn response(id: &Value, result: &Result<Value, RpcError>) -> String {
    match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error }),
    }
    .to_string()
}

/// A new random token, as hex.
pub fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|e| format!("no random bytes: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Whether `given` is `expected`, compared in time that does not depend on where they differ.
pub fn token_matches(expected: &str, given: &str) -> bool {
    let (a, b) = (expected.as_bytes(), given.as_bytes());
    if a.is_empty() || a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// The upgrade request's header with Termpaper's nonce, and the response's with the harness's.
pub const NONCE_HEADER: &str = "x-termpaper-harness-nonce";
/// The response's header with the harness's proof.
pub const PROOF_HEADER: &str = "x-termpaper-harness-proof";
/// What `connect` says of a listener that could not prove it holds the token (it is not asked again).
pub const NOT_THE_HARNESS: &str = "did not prove it is the harness";
/// The notification Termpaper's proof comes in, its first message.
pub const PROOF_METHOD: &str = "proof";

/// HMAC-SHA256 of `message` keyed with `token`, as hex.
pub fn proof(token: &str, message: &str) -> String {
    use hmac::Mac;
    let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(token.as_bytes())
        .expect("HMAC takes a key of any length");
    mac.update(message.as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The harness's proof for Termpaper's nonce.
pub fn harness_proof(token: &str, nonce: &str) -> String {
    proof(token, &format!("harness:{nonce}"))
}

/// Termpaper's proof for the harness's nonce.
pub fn termpaper_proof(token: &str, nonce: &str) -> String {
    proof(token, &format!("termpaper:{nonce}"))
}

/// Whether `nonce` is one: 64 hex digits.
pub fn is_nonce(nonce: &str) -> bool {
    nonce.len() == TOKEN_BYTES * 2 && nonce.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The loopback address in a `ws://127.0.0.1:PORT/` URL; None for anything else (another host, TLS, no port).
pub fn loopback_address(url: &str) -> Option<SocketAddr> {
    let rest = url.strip_prefix("ws://127.0.0.1:")?;
    let port = rest.strip_suffix('/').unwrap_or(rest);
    let port: u16 = port.parse().ok().filter(|p| *p != 0)?;
    Some(SocketAddr::from(([127, 0, 0, 1], port)))
}

/// The URL Termpaper is given for the harness's listener.
pub fn url_of(address: SocketAddr) -> String {
    format!("ws://{address}/")
}

/// A window's bounds, in logical pixels (`ENV_BOUNDS`).
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Bounds {
    /// `x,y,width,height`, each a number, with a positive width and height.
    pub fn parse(text: &str) -> Option<Bounds> {
        let parts: Vec<f64> = text
            .split(',')
            .map(|p| p.trim().parse::<f64>())
            .collect::<Result<_, _>>()
            .ok()?;
        match parts[..] {
            [x, y, width, height]
                if parts.iter().all(|p| p.is_finite()) && width > 0.0 && height > 0.0 =>
            {
                Some(Bounds {
                    x,
                    y,
                    width,
                    height,
                })
            }
            _ => None,
        }
    }

    pub fn to_env(self) -> String {
        format!("{},{},{},{}", self.x, self.y, self.width, self.height)
    }
}

fn config() -> WebSocketConfig {
    WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE))
}

fn header<'a>(headers: &'a tungstenite::http::HeaderMap, name: &str) -> &'a str {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
}

/// The harness's side of a connection: the upgrade, taken only from a loopback peer that sends a nonce;
/// the response proves the harness holds the token. The connection is the harness's only once Termpaper's
/// first message has proved it holds the token too.
pub fn accept(stream: TcpStream, token: &str) -> Result<WebSocket<TcpStream>, String> {
    let peer = stream.peer_addr().map_err(|e| e.to_string())?;
    if !peer.ip().is_loopback() {
        return Err(format!("{peer} is not a loopback address"));
    }
    // The handshake and the proof are read without the pump's short timeout, but never wait for ever.
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    let ours = new_token()?;
    // Its error is tungstenite's ErrorResponse, as its Callback trait has it: it cannot be boxed.
    #[allow(clippy::result_large_err)]
    let answer = |request: &tungstenite::handshake::server::Request,
                  mut response: tungstenite::handshake::server::Response| {
        let theirs = header(request.headers(), NONCE_HEADER);
        if !is_nonce(theirs) {
            let mut refused = tungstenite::handshake::server::ErrorResponse::new(Some(
                "a nonce is needed".to_string(),
            ));
            *refused.status_mut() = tungstenite::http::StatusCode::BAD_REQUEST;
            return Err(refused);
        }
        let headers = response.headers_mut();
        for (name, value) in [
            (PROOF_HEADER, harness_proof(token, theirs)),
            (NONCE_HEADER, ours.clone()),
        ] {
            if let Ok(value) = value.parse() {
                headers.insert(name, value);
            }
        }
        Ok(response)
    };
    let mut socket = tungstenite::accept_hdr_with_config(stream, answer, Some(config()))
        .map_err(|e| format!("refused a connection from {peer}: {e}"))?;
    let proved = match socket.read() {
        Ok(Message::Text(text)) => match parse(text.as_str()) {
            Ok(Incoming::Notification { method, params }) if method == PROOF_METHOD => {
                token_matches(
                    &termpaper_proof(token, &ours),
                    params["proof"].as_str().unwrap_or(""),
                )
            }
            _ => false,
        },
        _ => false,
    };
    if !proved {
        let _ = socket.close(None);
        let _ = socket.flush();
        return Err(format!(
            "refused a connection from {peer}: it did not prove it holds the token"
        ));
    }
    Ok(socket)
}

/// Termpaper's side: connects to the harness at `url` (loopback only) and checks it holds `token`,
/// then proves it holds it too. The token itself is never sent.
pub fn connect(url: &str, token: &str) -> Result<WebSocket<TcpStream>, String> {
    use tungstenite::client::IntoClientRequest;
    let address =
        loopback_address(url).ok_or_else(|| format!("{url} is not ws://127.0.0.1:PORT/"))?;
    let stream =
        TcpStream::connect_timeout(&address, Duration::from_secs(5)).map_err(|e| e.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    let _ = stream.set_nodelay(true);
    let ours = new_token()?;
    let mut request = url.into_client_request().map_err(|e| e.to_string())?;
    request.headers_mut().insert(
        NONCE_HEADER,
        ours.parse()
            .map_err(|_| "the nonce is not a header value")?,
    );
    let (mut socket, response) =
        tungstenite::client::client_with_config(request, stream, Some(config()))
            .map_err(|e| format!("the harness at {url} refused the connection: {e}"))?;
    let theirs = header(response.headers(), NONCE_HEADER).to_string();
    if !token_matches(
        &harness_proof(token, &ours),
        header(response.headers(), PROOF_HEADER),
    ) || !is_nonce(&theirs)
    {
        let _ = socket.close(None);
        let _ = socket.flush();
        return Err(format!("{url} {NOT_THE_HARNESS}: not connected"));
    }
    socket
        .send(Message::text(notification(
            PROOF_METHOD,
            &json!({ "proof": termpaper_proof(token, &theirs) }),
        )))
        .map_err(|e| e.to_string())?;
    Ok(socket)
}

/// What a `Peer` does with what the other end sends.
pub trait Handler: Send + Sync + 'static {
    /// A request; its answer is sent back as the response. Each runs on a thread of its own.
    fn request(&self, method: &str, params: Value) -> Result<Value, RpcError>;
    /// A notification, on the pump's thread: it should not take long.
    fn notification(&self, method: &str, params: Value) {
        let _ = (method, params);
    }
    /// The connection ended (either end closed it, or it broke), and why, as this end saw it.
    fn closed(&self, why: &str) {
        let _ = why;
    }
}

type Pending = Arc<Mutex<HashMap<u64, Sender<Result<Value, RpcError>>>>>;

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// One end of a connection: sends requests and notifications, and answers the other end's through
/// its `Handler`. A pump thread owns the socket: it sends what is queued and reads in short slices,
/// so either end can send at any time. Cloned handles share the connection.
#[derive(Clone)]
pub struct Peer {
    out: Sender<Outgoing>,
    pending: Pending,
    next: Arc<AtomicU64>,
    open: Arc<AtomicBool>,
}

enum Outgoing {
    Text(String),
    Close,
}

impl Peer {
    /// Starts the pump for `socket`, which `handler` answers.
    pub fn start(socket: WebSocket<TcpStream>, handler: Arc<dyn Handler>) -> Result<Peer, String> {
        // Non-blocking, not a read timeout: on Windows a blocking read that times out leaves the socket in
        // an indeterminate state (Winsock's SO_RCVTIMEO), and minutes later a read failed with
        // WSA_IO_PENDING (os error 997), which ended the connection and so Termpaper (the soak's 1-hour
        // run of 2026-11-12, 4 minutes in, every time).
        socket
            .get_ref()
            .set_nonblocking(true)
            .map_err(|e| e.to_string())?;
        let _ = socket.get_ref().set_nodelay(true);
        let (out, queued) = mpsc::channel();
        let peer = Peer {
            out,
            pending: Arc::default(),
            next: Arc::new(AtomicU64::new(1)),
            open: Arc::new(AtomicBool::new(true)),
        };
        let pump = peer.clone();
        std::thread::Builder::new()
            .name("harness-pump".into())
            .spawn(move || pump.run(socket, queued, handler))
            .map_err(|e| e.to_string())?;
        Ok(peer)
    }

    /// Whether the connection is still up.
    pub fn is_open(&self) -> bool {
        self.open.load(Ordering::SeqCst)
    }

    /// Sends a request and waits up to `timeout` for its response.
    pub fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        if !self.is_open() {
            return Err(RpcError::new(code::CLOSED, "not connected"));
        }
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        lock(&self.pending).insert(id, tx);
        if self
            .out
            .send(Outgoing::Text(request(id, method, &params)))
            .is_err()
        {
            lock(&self.pending).remove(&id);
            return Err(RpcError::new(code::CLOSED, "not connected"));
        }
        let answer = rx.recv_timeout(timeout);
        lock(&self.pending).remove(&id);
        match answer {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => Err(RpcError::new(
                code::TIMEOUT,
                format!("{method}: no response in {} ms", timeout.as_millis()),
            )),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err(RpcError::new(code::CLOSED, "the connection closed"))
            }
        }
    }

    /// Answers every request still waiting with `error` at once, as when what was to answer them is gone;
    /// how many there were.
    pub fn fail_pending(&self, error: &RpcError) -> usize {
        let waiting: Vec<_> = lock(&self.pending).drain().collect();
        for (_, tx) in &waiting {
            let _ = tx.send(Err(error.clone()));
        }
        waiting.len()
    }

    /// Sends a notification (no response).
    pub fn notify(&self, method: &str, params: Value) {
        let _ = self.out.send(Outgoing::Text(notification(method, &params)));
    }

    /// Closes the connection.
    pub fn close(&self) {
        let _ = self.out.send(Outgoing::Close);
    }

    fn run(
        self,
        mut socket: WebSocket<TcpStream>,
        queued: Receiver<Outgoing>,
        handler: Arc<dyn Handler>,
    ) {
        let mut closing = false;
        let why;
        let pending = |e: &tungstenite::Error| matches!(e, tungstenite::Error::Io(e) if e.kind() == ErrorKind::WouldBlock);
        'pump: loop {
            let mut busy = false;
            loop {
                match queued.try_recv() {
                    Ok(Outgoing::Text(text)) => {
                        busy = true;
                        let len = text.len();
                        // Queued in the socket's buffer, the rest written as the socket takes it.
                        match socket.send(Message::text(text)) {
                            Ok(()) => {}
                            Err(e) if pending(&e) => {}
                            Err(e) => {
                                why = format!("sending a message of {len} bytes: {e}");
                                break 'pump;
                            }
                        }
                    }
                    Ok(Outgoing::Close) => {
                        closing = true;
                        let _ = socket.close(None);
                        let _ = socket.flush();
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                    // Every handle is gone: nobody can send or hear any more.
                    Err(mpsc::TryRecvError::Disconnected) => {
                        if !closing {
                            closing = true;
                            let _ = socket.close(None);
                        }
                        break;
                    }
                }
            }
            match socket.read() {
                Ok(Message::Text(text)) => self.dispatch(text.as_str(), &handler),
                Ok(_) => {}
                Err(e) if pending(&e) => {
                    // A pong queued by a ping, or the rest of a write, goes out now.
                    match socket.flush() {
                        Ok(()) => {}
                        Err(e) if pending(&e) => busy = true,
                        Err(e) => {
                            why = format!("flushing: {e}");
                            break;
                        }
                    }
                    if !busy {
                        std::thread::sleep(IDLE_SLICE);
                    }
                }
                Err(e) => {
                    why = if closing {
                        format!("closed as asked ({e})")
                    } else {
                        format!("reading: {e}")
                    };
                    break;
                }
            }
        }
        self.open.store(false, Ordering::SeqCst);
        for (_, waiting) in lock(&self.pending).drain() {
            let _ = waiting.send(Err(RpcError::new(code::CLOSED, "the connection closed")));
        }
        handler.closed(&why);
    }

    fn dispatch(&self, text: &str, handler: &Arc<dyn Handler>) {
        match parse(text) {
            Ok(Incoming::Response { id, result }) => {
                if let Some(waiting) = id.as_u64().and_then(|id| lock(&self.pending).remove(&id)) {
                    let _ = waiting.send(result);
                }
            }
            Ok(Incoming::Notification { method, params }) => handler.notification(&method, params),
            Ok(Incoming::Request { id, method, params }) => {
                let handler = handler.clone();
                let out = self.out.clone();
                let spawned = std::thread::Builder::new()
                    .name("harness-request".into())
                    .spawn(move || {
                        let result = handler.request(&method, params);
                        let _ = out.send(Outgoing::Text(response(&id, &result)));
                    });
                if let Err(e) = spawned {
                    let _ = self.out.send(Outgoing::Text(response(
                        &Value::Null,
                        &Err(RpcError::new(code::INTERNAL, e.to_string())),
                    )));
                }
            }
            // An answer with the id of what could not be read, where it has one (JSON-RPC 2.0, section 5).
            Err(error) => {
                let id = serde_json::from_str::<Value>(text)
                    .ok()
                    .and_then(|v| v.get("id").cloned())
                    .unwrap_or(Value::Null);
                let _ = self.out.send(Outgoing::Text(response(&id, &Err(error))));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn requests_notifications_and_responses_are_read() {
        assert_eq!(
            parse(r#"{"jsonrpc":"2.0","id":3,"method":"pane.text","params":{"pane":0}}"#),
            Ok(Incoming::Request {
                id: json!(3),
                method: "pane.text".into(),
                params: json!({ "pane": 0 })
            })
        );
        assert_eq!(
            parse(r#"{"jsonrpc":"2.0","method":"log"}"#),
            Ok(Incoming::Notification {
                method: "log".into(),
                params: Value::Null
            })
        );
        assert_eq!(
            parse(r#"{"jsonrpc":"2.0","id":"a","result":[1]}"#),
            Ok(Incoming::Response {
                id: json!("a"),
                result: Ok(json!([1]))
            })
        );
        assert_eq!(
            parse(r#"{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"no method x"}}"#),
            Ok(Incoming::Response {
                id: json!(1),
                result: Err(RpcError::method_not_found("x"))
            })
        );
    }

    #[test]
    fn what_is_not_json_rpc_2_is_refused() {
        assert_eq!(parse("{").unwrap_err().code, code::PARSE_ERROR);
        for bad in [
            r#"[]"#,
            r#"{"id":1,"method":"x"}"#,
            r#"{"jsonrpc":"1.0","id":1,"method":"x"}"#,
            r#"{"jsonrpc":"2.0","id":1,"method":7}"#,
            r#"{"jsonrpc":"2.0","id":1,"method":"x","params":3}"#,
            r#"{"jsonrpc":"2.0","id":1}"#,
            r#"{"jsonrpc":"2.0","id":1,"result":1,"error":{"code":1,"message":"m"}}"#,
            r#"{"jsonrpc":"2.0","id":1,"error":"no"}"#,
        ] {
            assert_eq!(parse(bad).unwrap_err().code, code::INVALID_REQUEST, "{bad}");
        }
    }

    #[test]
    fn what_is_written_reads_back() {
        let params = json!({ "text": "echo hi\r" });
        assert_eq!(
            parse(&request(9, "pane.send", &params)),
            Ok(Incoming::Request {
                id: json!(9),
                method: "pane.send".into(),
                params: params.clone()
            })
        );
        assert_eq!(
            parse(&notification("log", &params)),
            Ok(Incoming::Notification {
                method: "log".into(),
                params: params.clone()
            })
        );
        let failed = Err(RpcError::failed("no window w9"));
        assert_eq!(
            parse(&response(&json!(4), &failed)),
            Ok(Incoming::Response {
                id: json!(4),
                result: failed
            })
        );
    }

    #[test]
    fn tokens_are_random_hex_and_compared_whole() {
        let a = new_token().unwrap();
        let b = new_token().unwrap();
        assert_eq!(a.len(), TOKEN_BYTES * 2);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
        assert!(token_matches(&a, &a.clone()));
        assert!(!token_matches(&a, &b));
        assert!(!token_matches(&a, &a[..10]));
        assert!(!token_matches("", ""));
        // Each end's proof is the token's HMAC of its own message, and differs from the other's.
        let nonce = new_token().unwrap();
        assert!(is_nonce(&nonce));
        assert!(!is_nonce("xyz") && !is_nonce(&nonce[1..]));
        assert_eq!(harness_proof(&a, &nonce).len(), 64);
        assert_ne!(harness_proof(&a, &nonce), termpaper_proof(&a, &nonce));
        assert_ne!(harness_proof(&a, &nonce), harness_proof(&b, &nonce));
        // RFC 4231, test case 2.
        assert_eq!(
            proof("Jefe", "what do ya want for nothing?"),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn only_a_loopback_url_with_a_port_is_taken() {
        assert_eq!(
            loopback_address("ws://127.0.0.1:4567/"),
            Some(SocketAddr::from(([127, 0, 0, 1], 4567)))
        );
        assert_eq!(
            loopback_address("ws://127.0.0.1:4567"),
            Some(SocketAddr::from(([127, 0, 0, 1], 4567)))
        );
        for bad in [
            "ws://localhost:4567/",
            "ws://10.0.0.1:4567/",
            "wss://127.0.0.1:4567/",
            "ws://127.0.0.1:0/",
            "ws://127.0.0.1/",
            "ws://127.0.0.1:4567/x",
            "",
        ] {
            assert_eq!(loopback_address(bad), None, "{bad}");
        }
        let address = SocketAddr::from(([127, 0, 0, 1], 80));
        assert_eq!(loopback_address(&url_of(address)), Some(address));
    }

    #[test]
    fn bounds_are_four_numbers_with_a_size() {
        let b = Bounds::parse("10, -20.5,900,600").unwrap();
        assert_eq!(
            b,
            Bounds {
                x: 10.0,
                y: -20.5,
                width: 900.0,
                height: 600.0
            }
        );
        assert_eq!(Bounds::parse(&b.to_env()), Some(b));
        for bad in [
            "",
            "1,2,3",
            "1,2,3,4,5",
            "1,2,0,4",
            "1,2,3,-4",
            "a,2,3,4",
            "1,2,inf,4",
        ] {
            assert_eq!(Bounds::parse(bad), None, "{bad}");
        }
    }

    /// Answers `echo` with its params, `fail` with an error; counts notifications and the close.
    #[derive(Default)]
    struct Echo {
        heard: Mutex<Vec<String>>,
        closed: AtomicBool,
    }

    impl Handler for Echo {
        fn request(&self, method: &str, params: Value) -> Result<Value, RpcError> {
            match method {
                "echo" => Ok(params),
                "fail" => Err(RpcError::failed("as asked")),
                "sleep" => {
                    std::thread::sleep(Duration::from_millis(params["ms"].as_u64().unwrap_or(0)));
                    Ok(Value::Null)
                }
                other => Err(RpcError::method_not_found(other)),
            }
        }
        fn notification(&self, method: &str, _: Value) {
            lock(&self.heard).push(method.to_string());
        }
        fn closed(&self, _: &str) {
            self.closed.store(true, Ordering::SeqCst);
        }
    }

    fn wait_for(test: impl Fn() -> bool) -> bool {
        for _ in 0..100 {
            if test() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    /// A harness and a Termpaper end on loopback, each with an `Echo`.
    fn pair(token: &str, given: &str) -> Result<(Peer, Arc<Echo>, Peer, Arc<Echo>), String> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = url_of(listener.local_addr().unwrap());
        let token = token.to_string();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            accept(stream, &token)
        });
        let client = connect(&url, given);
        let server = server.join().unwrap();
        let (server, client) = (server?, client?);
        let (a, b) = (Arc::new(Echo::default()), Arc::new(Echo::default()));
        Ok((
            Peer::start(server, a.clone())?,
            a,
            Peer::start(client, b.clone())?,
            b,
        ))
    }

    #[test]
    fn both_ends_send_requests_and_notifications() {
        let token = new_token().unwrap();
        let (harness, harness_heard, termpaper, termpaper_heard) = pair(&token, &token).unwrap();
        let second = Duration::from_secs(5);
        assert_eq!(
            harness.request("echo", json!({ "n": 1 }), second),
            Ok(json!({ "n": 1 }))
        );
        assert_eq!(
            termpaper.request("echo", json!([2]), second),
            Ok(json!([2]))
        );
        assert_eq!(
            harness.request("fail", Value::Null, second),
            Err(RpcError::failed("as asked"))
        );
        assert_eq!(
            harness
                .request("nope", Value::Null, second)
                .unwrap_err()
                .code,
            code::METHOD_NOT_FOUND
        );
        termpaper.notify("log", json!({ "line": "x" }));
        assert!(wait_for(|| lock(&harness_heard.heard).as_slice() == ["log"]));
        // A large message (a capture's size) passes.
        let big = "x".repeat(4 << 20);
        assert_eq!(
            harness
                .request("echo", json!({ "png": big }), second)
                .unwrap()["png"]
                .as_str()
                .map(str::len),
            Some(4 << 20)
        );
        // Requests in flight at once each get their own answer.
        let answers: Vec<_> = (0..8)
            .map(|i| {
                let h = harness.clone();
                std::thread::spawn(move || h.request("echo", json!([i]), second))
            })
            .collect();
        for (i, a) in answers.into_iter().enumerate() {
            assert_eq!(a.join().unwrap(), Ok(json!([i])));
        }
        termpaper.close();
        assert!(wait_for(|| !harness.is_open() && !termpaper.is_open()));
        assert!(wait_for(|| harness_heard.closed.load(Ordering::SeqCst)));
        assert!(termpaper_heard.closed.load(Ordering::SeqCst));
        assert_eq!(
            harness
                .request("echo", Value::Null, second)
                .unwrap_err()
                .code,
            code::CLOSED
        );
    }

    /// Both ends sending large messages at once, faster than either reads, and a quiet spell after: every
    /// answer arrives whole, and the connection is still up (the pump's socket is non-blocking).
    #[test]
    fn large_messages_both_ways_at_once_and_a_quiet_spell_keep_the_connection() {
        let token = new_token().unwrap();
        let (harness, _, termpaper, _) = pair(&token, &token).unwrap();
        let wait = Duration::from_secs(30);
        let big = "y".repeat(3 << 20);
        let calls: Vec<_> = (0..6)
            .flat_map(|i| {
                let (h, t, b1, b2) = (harness.clone(), termpaper.clone(), big.clone(), big.clone());
                [
                    std::thread::spawn(move || h.request("echo", json!({ "i": i, "b": b1 }), wait)),
                    std::thread::spawn(move || t.request("echo", json!({ "i": i, "b": b2 }), wait)),
                ]
            })
            .collect();
        for c in calls {
            let got = c.join().unwrap().unwrap();
            assert_eq!(got["b"].as_str().map(str::len), Some(3 << 20));
        }
        std::thread::sleep(Duration::from_millis(1500));
        assert!(harness.is_open() && termpaper.is_open());
        assert_eq!(harness.request("echo", json!([1]), wait), Ok(json!([1])));
    }

    /// A listener that is not the harness: it answers the upgrade with `proof`, and gives back the request
    /// it was sent.
    fn impostor(proof: &'static str) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{BufRead, Write};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = url_of(listener.local_addr().unwrap());
        let heard = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
            let mut request = String::new();
            let mut key = String::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                    break;
                }
                if line.to_ascii_lowercase().starts_with("sec-websocket-key:") {
                    key = line.split_once(':').unwrap().1.trim().to_string();
                }
                request.push_str(&line);
            }
            let accept = tungstenite::handshake::derive_accept_key(key.as_bytes());
            let mut stream = stream;
            let _ = write!(
                stream,
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n{PROOF_HEADER}: {proof}\r\n{NONCE_HEADER}: {}\r\n\r\n",
                "0".repeat(64)
            );
            std::thread::sleep(Duration::from_millis(200));
            request
        });
        (url, heard)
    }

    #[test]
    fn a_listener_that_cannot_prove_the_token_is_dropped_and_learns_nothing() {
        let token = new_token().unwrap();
        for answer in ["", "not-a-proof"] {
            let (url, heard) = impostor(answer);
            let err = connect(&url, &token).unwrap_err();
            assert!(err.contains(NOT_THE_HARNESS), "{err}");
            let request = heard.join().unwrap();
            assert!(
                request.to_ascii_lowercase().contains(NONCE_HEADER),
                "{request}"
            );
            assert!(!request.contains(&token), "the token was sent: {request}");
            assert!(
                !request.to_ascii_lowercase().contains("authorization"),
                "{request}"
            );
        }
    }

    #[test]
    fn a_client_that_cannot_prove_the_token_never_becomes_termpaper() {
        use tungstenite::client::IntoClientRequest;
        let token = new_token().unwrap();
        for proof in [None, Some("0".repeat(64))] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = url_of(listener.local_addr().unwrap());
            let t = token.clone();
            let server = std::thread::spawn(move || accept(listener.accept().unwrap().0, &t));
            let stream = TcpStream::connect(loopback_address(&url).unwrap()).unwrap();
            let mut request = url.as_str().into_client_request().unwrap();
            request
                .headers_mut()
                .insert(NONCE_HEADER, new_token().unwrap().parse().unwrap());
            let (mut socket, _) = tungstenite::client::client(request, stream).unwrap();
            match &proof {
                Some(p) => socket
                    .send(Message::text(notification(
                        PROOF_METHOD,
                        &json!({ "proof": p }),
                    )))
                    .unwrap(),
                None => socket.send(Message::text(request_text())).unwrap(),
            }
            let err = server.join().unwrap().unwrap_err();
            assert!(err.contains("did not prove"), "{err}");
        }
        // No nonce at all: refused at the upgrade.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = url_of(listener.local_addr().unwrap());
        let t = token.clone();
        let server = std::thread::spawn(move || accept(listener.accept().unwrap().0, &t));
        let stream = TcpStream::connect(loopback_address(&url).unwrap()).unwrap();
        assert!(tungstenite::client::client(url.as_str(), stream).is_err());
        assert!(server.join().unwrap().is_err());
    }

    /// A request in place of the proof.
    fn request_text() -> String {
        request(1, "app.info", &json!({}))
    }

    #[test]
    fn a_connection_without_the_token_is_refused() {
        let token = new_token().unwrap();
        let wrong = new_token().unwrap();
        assert!(pair(&token, &wrong).is_err());
        assert!(pair(&token, "").is_err());
    }

    #[test]
    fn a_request_unanswered_times_out_and_one_cut_off_fails() {
        let token = new_token().unwrap();
        let (harness, _, termpaper, _) = pair(&token, &token).unwrap();
        assert_eq!(
            harness
                .request("sleep", json!({ "ms": 500 }), Duration::from_millis(50))
                .unwrap_err()
                .code,
            code::TIMEOUT
        );
        // One still waiting when the connection closes fails at once, not at its timeout.
        let waiting = {
            let h = harness.clone();
            std::thread::spawn(move || {
                h.request("sleep", json!({ "ms": 3000 }), Duration::from_secs(20))
            })
        };
        std::thread::sleep(Duration::from_millis(100));
        let started = std::time::Instant::now();
        termpaper.close();
        assert_eq!(waiting.join().unwrap().unwrap_err().code, code::CLOSED);
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
