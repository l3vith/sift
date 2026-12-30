use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;

pub const DEFAULT_BACKEND_PORT: u16 = 8787;
pub const BACKEND_ORIGIN_HEADER: &str = "http://127.0.0.1:1420";
pub const MAX_REQUEST_BODY_BYTES: usize = 1024 * 1024;
pub const MAX_HEADER_BYTES: usize = 16 * 1024;
pub const MAX_HEADER_LINES: usize = 64;
pub const MAX_JSON_RESPONSE_BYTES: usize = 1024 * 1024;
pub const MAX_STREAM_RESPONSE_BYTES: usize = 256 * 1024;
pub const MAX_ACTIVE_STREAMS: usize = 8;
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(70);
pub const LIVE_STREAM_TIMEOUT: Duration = Duration::from_secs(300);
const STREAM_READ_BUF_SIZE: usize = 8192;

/// Accepts only the live research API routes used by the desktop client.
pub fn is_allowed_live_route(method: &str, path: &str) -> bool {
    let (pathname, query) = path.split_once('?').unwrap_or((path, ""));
    let segments: Vec<&str> = pathname.split('/').collect();
    let id_ok = |value: &str| {
        !value.is_empty()
            && value.len() <= 128
            && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b':')
    };
    match (method, segments.as_slice()) {
        ("POST", ["", "runs", "propose" | "approve" | "execute"]) => query.is_empty(),
        ("GET", ["", "runs"]) => query.is_empty(),
        ("PATCH", ["", "runs", id, "plan"]) => query.is_empty() && id_ok(id),
        ("POST", ["", "runs", id, "cancel"]) => query.is_empty() && id_ok(id),
        ("GET", ["", "runs", id]) => query.is_empty() && id_ok(id),
        ("GET", ["", "runs", id, "trace"]) => query.is_empty() && id_ok(id),
        ("GET", ["", "runs", id, "anchors", anchor]) => query.is_empty() && id_ok(id) && id_ok(anchor),
        ("GET", ["", "runs", id, "events"]) => {
            id_ok(id)
                && (query.is_empty()
                    || query.strip_prefix("after=").is_some_and(|value| {
                        !value.is_empty() && value.len() <= 16 && value.bytes().all(|b| b.is_ascii_digit())
                    }))
        }
        _ => false,
    }
}

pub fn is_live_events_route(method: &str, path: &str) -> bool {
    method == "GET"
        && is_allowed_live_route(method, path)
        && path.split('?').next().is_some_and(|pathname| pathname.ends_with("/events"))
}

/// Strict allowlist of backend routes reachable from the packaged Tauri desktop shell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PilotEndpoint {
    Pilot,
    PilotOpenUi,
}

impl PilotEndpoint {
    pub fn path(self) -> &'static str {
        match self {
            PilotEndpoint::Pilot => "/api/pilot",
            PilotEndpoint::PilotOpenUi => "/api/pilot/openui",
        }
    }

    pub fn accept(self) -> &'static str {
        match self {
            PilotEndpoint::Pilot => "application/json",
            PilotEndpoint::PilotOpenUi => "text/plain",
        }
    }

    pub fn max_response_bytes(self) -> usize {
        match self {
            PilotEndpoint::Pilot => MAX_JSON_RESPONSE_BYTES,
            PilotEndpoint::PilotOpenUi => MAX_STREAM_RESPONSE_BYTES,
        }
    }
}

/// Validates that the caller webview URL is the packaged Tauri local origin.
/// Rejects dev servers, remote origins, non-default ports, and unexpected schemes.
pub fn is_allowed_webview_origin(url: &tauri::Url) -> bool {
    if url.port().is_some() {
        return false;
    }
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) => true,
        ("http" | "https", Some("tauri.localhost")) => true,
        _ => false,
    }
}

/// Parses optional `SIFT_DESKTOP_BACKEND_PORT` strictly as a TCP port (`1..=65535`).
/// The target host is always hardcoded to loopback `127.0.0.1` and cannot be overridden.
pub fn parse_backend_port(raw: Option<&str>) -> Result<u16, String> {
    let Some(value) = raw else {
        return Ok(DEFAULT_BACKEND_PORT);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(DEFAULT_BACKEND_PORT);
    }
    let port = trimmed
        .parse::<u16>()
        .map_err(|_| "Invalid SIFT_DESKTOP_BACKEND_PORT; expected integer 1..=65535.".to_string())?;
    if port == 0 {
        return Err("Invalid SIFT_DESKTOP_BACKEND_PORT; port 0 is not allowed.".to_string());
    }
    Ok(port)
}

pub fn resolve_backend_port() -> Result<u16, String> {
    let raw = std::env::var("SIFT_DESKTOP_BACKEND_PORT").ok();
    parse_backend_port(raw.as_deref())
}

pub fn backend_socket_addr(port: u16) -> SocketAddr {
    SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port))
}

pub fn validate_request_body(body: &str) -> Result<(), String> {
    if body.len() > MAX_REQUEST_BODY_BYTES {
        return Err("Request body too large".to_string());
    }
    Ok(())
}

/// Validates a caller-provided stream cancellation ID to bounded safe characters.
pub fn is_valid_request_id(request_id: &str) -> bool {
    !request_id.is_empty()
        && request_id.len() <= 64
        && request_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BridgeResponse {
    pub status: u16,
    pub content_type: String,
    pub cache_control: Option<String>,
    pub x_content_type_options: Option<String>,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum StreamEvent {
    #[serde(rename_all = "camelCase")]
    Headers {
        status: u16,
        content_type: String,
        cache_control: Option<String>,
        x_content_type_options: Option<String>,
    },
    Chunk(String),
    End,
    #[serde(rename_all = "camelCase")]
    Error {
        status: u16,
        message: String,
        after_headers: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResponseHead {
    pub status: u16,
    pub content_type: String,
    pub cache_control: Option<String>,
    pub x_content_type_options: Option<String>,
    pub chunked: bool,
    pub content_length: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BridgeError {
    pub status: u16,
    pub message: String,
}

impl BridgeError {
    pub fn unavailable(port: u16) -> Self {
        Self {
            status: 503,
            message: format!(
                "Local Sift backend is not reachable on 127.0.0.1:{port}. Start it in backend/ with: npm run start"
            ),
        }
    }

    pub fn timeout() -> Self {
        Self {
            status: 504,
            message: "Local Sift backend request timed out.".to_string(),
        }
    }

    pub fn bad_gateway(detail: &str) -> Self {
        Self {
            status: 502,
            message: detail.to_string(),
        }
    }

    pub fn payload_too_large() -> Self {
        Self {
            status: 413,
            message: "Request body too large".to_string(),
        }
    }
}

/// Handle for cancelling an in-flight blocking loopback TCP stream immediately.
#[derive(Default)]
pub struct StreamHandle {
    cancelled: AtomicBool,
    socket: Mutex<Option<TcpStream>>,
}

impl StreamHandle {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn attach(&self, stream: &TcpStream) -> bool {
        if self.is_cancelled() {
            let _ = stream.shutdown(Shutdown::Both);
            return false;
        }
        if let Ok(cloned) = stream.try_clone() {
            if let Ok(mut guard) = self.socket.lock() {
                *guard = Some(cloned);
            }
            if self.is_cancelled() {
                let _ = stream.shutdown(Shutdown::Both);
                return false;
            }
        }
        true
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.socket.lock()
            && let Some(sock) = guard.take()
        {
            let _ = sock.shutdown(Shutdown::Both);
        }
    }

    pub fn clear_socket(&self) {
        if let Ok(mut guard) = self.socket.lock() {
            *guard = None;
        }
    }
}

/// Tracks active streaming requests so UI abort and app shutdown tear down upstream sockets.
#[derive(Default)]
pub struct ActiveStreams {
    handles: Mutex<HashMap<String, Arc<StreamHandle>>>,
}

impl ActiveStreams {
    pub fn register(&self, request_id: String, handle: Arc<StreamHandle>) -> Result<(), BridgeError> {
        let mut guard = self
            .handles
            .lock()
            .map_err(|_| BridgeError::bad_gateway("Desktop stream registry unavailable."))?;
        if guard.len() >= MAX_ACTIVE_STREAMS {
            return Err(BridgeError {
                status: 429,
                message: "Too many active desktop streams. Please retry shortly.".to_string(),
            });
        }
        guard.insert(request_id, handle);
        Ok(())
    }

    pub fn cancel(&self, request_id: &str) -> bool {
        let handle = self
            .handles
            .lock()
            .ok()
            .and_then(|guard| guard.get(request_id).cloned());
        if let Some(handle) = handle {
            handle.cancel();
            true
        } else {
            false
        }
    }

    pub fn remove(&self, request_id: &str) {
        if let Ok(mut guard) = self.handles.lock() {
            guard.remove(request_id);
        }
    }

    pub fn cancel_all(&self) {
        let handles: Vec<Arc<StreamHandle>> = self
            .handles
            .lock()
            .map(|guard| guard.values().cloned().collect())
            .unwrap_or_default();
        for handle in handles {
            handle.cancel();
        }
    }
}

/// Incremental UTF-8 decoder preserving incomplete multi-byte sequences across TCP chunks.
#[derive(Default)]
pub struct Utf8StreamDecoder {
    pending: Vec<u8>,
}

impl Utf8StreamDecoder {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        if bytes.is_empty() {
            return String::new();
        }
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        loop {
            match std::str::from_utf8(&self.pending) {
                Ok(valid) => {
                    out.push_str(valid);
                    self.pending.clear();
                    break;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to > 0 {
                        let prefix = std::str::from_utf8(&self.pending[..valid_up_to])
                            .expect("valid_up_to slice must be valid UTF-8");
                        out.push_str(prefix);
                        self.pending.drain(..valid_up_to);
                    }
                    if let Some(invalid_len) = err.error_len() {
                        out.push('\u{FFFD}');
                        self.pending.drain(..invalid_len);
                    } else {
                        // Incomplete trailing UTF-8 sequence; wait for the next chunk.
                        break;
                    }
                }
            }
        }
        out
    }

    pub fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let out = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        out
    }
}

fn sanitize_header_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return None;
    }
    Some(trimmed.to_string())
}

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    max_len: usize,
    total_read: &mut usize,
) -> io::Result<Option<String>> {
    let mut buf = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "truncated HTTP line",
            ));
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if buf.len() + take > max_len || *total_read + take > MAX_HEADER_BYTES {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "HTTP header too large",
                ));
            }
            buf.extend_from_slice(&available[..take]);
            reader.consume(take);
            *total_read += take;
            break;
        }
        let take = available.len();
        if buf.len() + take > max_len || *total_read + take > MAX_HEADER_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "HTTP header too large",
            ));
        }
        buf.extend_from_slice(available);
        reader.consume(take);
        *total_read += take;
    }
    let line = std::str::from_utf8(&buf)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "non-UTF-8 HTTP header"))?;
    Ok(Some(
        line.trim_end_matches('\n')
            .trim_end_matches('\r')
            .to_string(),
    ))
}

fn parse_status_line(line: &str) -> Result<u16, BridgeError> {
    let mut parts = line.split_whitespace();
    let version = parts.next().unwrap_or("");
    if version != "HTTP/1.1" && version != "HTTP/1.0" {
        return Err(BridgeError::bad_gateway(
            "Invalid HTTP version from local Sift backend.",
        ));
    }
    let status_str = parts.next().unwrap_or("");
    let status = status_str.parse::<u16>().map_err(|_| {
        BridgeError::bad_gateway("Invalid HTTP status from local Sift backend.")
    })?;
    if !(100..=599).contains(&status) {
        return Err(BridgeError::bad_gateway(
            "Out-of-range HTTP status from local Sift backend.",
        ));
    }
    Ok(status)
}

pub fn read_response_head<R: BufRead>(reader: &mut R) -> Result<ResponseHead, BridgeError> {
    let mut total_read = 0usize;
    let status_line = read_bounded_line(reader, 2048, &mut total_read)
        .map_err(|err| map_io_error(err, None))?
        .ok_or_else(|| BridgeError::bad_gateway("Empty response from local Sift backend."))?;
    let status = parse_status_line(&status_line)?;

    let mut content_type: Option<String> = None;
    let mut cache_control: Option<String> = None;
    let mut x_content_type_options: Option<String> = None;
    let mut chunked = false;
    let mut content_length: Option<usize> = None;

    for _ in 0..MAX_HEADER_LINES {
        let line = read_bounded_line(reader, 4096, &mut total_read)
            .map_err(|err| map_io_error(err, None))?
            .ok_or_else(|| {
                BridgeError::bad_gateway("Incomplete headers from local Sift backend.")
            })?;
        if line.is_empty() {
            return Ok(ResponseHead {
                status,
                content_type: content_type
                    .unwrap_or_else(|| "application/octet-stream".to_string()),
                cache_control,
                x_content_type_options,
                chunked,
                content_length,
            });
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(BridgeError::bad_gateway(
                "Malformed header from local Sift backend.",
            ));
        };
        let lower_name = name.trim().to_ascii_lowercase();
        let Some(clean_value) = sanitize_header_value(value) else {
            continue;
        };
        match lower_name.as_str() {
            "content-type" => content_type = Some(clean_value),
            "cache-control" => cache_control = Some(clean_value),
            "x-content-type-options" => x_content_type_options = Some(clean_value),
            "transfer-encoding" => {
                if clean_value
                    .split(',')
                    .any(|part| part.trim().eq_ignore_ascii_case("chunked"))
                {
                    chunked = true;
                }
            }
            "content-length" => {
                if let Ok(len) = clean_value.parse::<usize>() {
                    content_length = Some(len);
                } else {
                    return Err(BridgeError::bad_gateway(
                        "Invalid Content-Length from local Sift backend.",
                    ));
                }
            }
            _ => {}
        }
    }

    Err(BridgeError::bad_gateway(
        "Too many response headers from local Sift backend.",
    ))
}

fn read_chunked_body<R: BufRead, F: FnMut(&[u8]) -> Result<(), BridgeError>>(
    reader: &mut R,
    max_bytes: usize,
    mut on_bytes: F,
) -> Result<(), BridgeError> {
    let mut total = 0usize;
    let mut scratch = [0u8; STREAM_READ_BUF_SIZE];

    loop {
        let mut header_bytes = 0usize;
        let size_line = read_bounded_line(reader, 1024, &mut header_bytes)
            .map_err(|err| map_io_error(err, None))?
            .ok_or_else(|| {
                BridgeError::bad_gateway("Truncated chunked stream from local Sift backend.")
            })?;
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let chunk_size = usize::from_str_radix(size_hex, 16).map_err(|_| {
            BridgeError::bad_gateway("Invalid chunk size from local Sift backend.")
        })?;
        if chunk_size == 0 {
            // Drain optional trailer lines up to the terminating empty line.
            let mut trailer_bytes = 0usize;
            for _ in 0..MAX_HEADER_LINES {
                match read_bounded_line(reader, 1024, &mut trailer_bytes)
                    .map_err(|err| map_io_error(err, None))?
                {
                    Some(line) if line.is_empty() => return Ok(()),
                    Some(_) => continue,
                    None => return Ok(()),
                }
            }
            return Ok(());
        }
        if total.saturating_add(chunk_size) > max_bytes {
            return Err(BridgeError::bad_gateway(
                "Local Sift backend response exceeded size limit.",
            ));
        }

        let mut remaining = chunk_size;
        while remaining > 0 {
            let want = remaining.min(scratch.len());
            let read = reader
                .read(&mut scratch[..want])
                .map_err(|err| map_io_error(err, None))?;
            if read == 0 {
                return Err(BridgeError::bad_gateway(
                    "Unexpected EOF in chunked stream from local Sift backend.",
                ));
            }
            total += read;
            remaining -= read;
            on_bytes(&scratch[..read])?;
        }

        // Consume trailing CRLF (or LF) after each chunk payload.
        let mut crlf_bytes = 0usize;
        let trailing = read_bounded_line(reader, 4, &mut crlf_bytes)
            .map_err(|err| map_io_error(err, None))?
            .ok_or_else(|| {
                BridgeError::bad_gateway("Missing chunk terminator from local Sift backend.")
            })?;
        if !trailing.is_empty() {
            return Err(BridgeError::bad_gateway(
                "Malformed chunk terminator from local Sift backend.",
            ));
        }
    }
}

fn read_sized_or_eof_body<R: Read, F: FnMut(&[u8]) -> Result<(), BridgeError>>(
    reader: &mut R,
    content_length: Option<usize>,
    max_bytes: usize,
    mut on_bytes: F,
) -> Result<(), BridgeError> {
    if let Some(len) = content_length
        && len > max_bytes
    {
        return Err(BridgeError::bad_gateway(
            "Local Sift backend response exceeded size limit.",
        ));
    }

    let mut total = 0usize;
    let mut scratch = [0u8; STREAM_READ_BUF_SIZE];
    loop {
        let limit = match content_length {
            Some(expected) => {
                let remaining = expected.saturating_sub(total);
                if remaining == 0 {
                    return Ok(());
                }
                remaining.min(scratch.len())
            }
            None => scratch.len(),
        };
        let read = reader
            .read(&mut scratch[..limit])
            .map_err(|err| map_io_error(err, None))?;
        if read == 0 {
            if let Some(expected) = content_length
                && total < expected
            {
                return Err(BridgeError::bad_gateway(
                    "Truncated response from local Sift backend.",
                ));
            }
            return Ok(());
        }
        total += read;
        if total > max_bytes {
            return Err(BridgeError::bad_gateway(
                "Local Sift backend response exceeded size limit.",
            ));
        }
        on_bytes(&scratch[..read])?;
    }
}

fn map_io_error(err: io::Error, port: Option<u16>) -> BridgeError {
    match err.kind() {
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => BridgeError::timeout(),
        io::ErrorKind::ConnectionRefused | io::ErrorKind::NotConnected => {
            BridgeError::unavailable(port.unwrap_or(DEFAULT_BACKEND_PORT))
        }
        _ => BridgeError::bad_gateway("Local Sift backend connection failed."),
    }
}

fn format_http_request(endpoint: PilotEndpoint, port: u16, body: &str) -> String {
    format!(
        "POST {} HTTP/1.1\r\n\
         Host: 127.0.0.1:{}\r\n\
         Origin: {}\r\n\
         Content-Type: application/json\r\n\
         Accept: {}\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\
         \r\n",
        endpoint.path(),
        port,
        BACKEND_ORIGIN_HEADER,
        endpoint.accept(),
        body.len()
    )
}

fn format_live_http_request(method: &str, path: &str, port: u16, body: &str, accept: &str) -> String {
    format!(
        "{method} {path} HTTP/1.1\r\n\
         Host: 127.0.0.1:{port}\r\n\
         Origin: {BACKEND_ORIGIN_HEADER}\r\n\
         Content-Type: application/json\r\n\
         Accept: {accept}\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\
         \r\n",
        body.len()
    )
}

fn open_live_request(
    method: &str,
    path: &str,
    port: u16,
    body: &str,
    accept: &str,
    handle: Option<&StreamHandle>,
) -> Result<BufReader<TcpStream>, BridgeError> {
    if !is_allowed_live_route(method, path) {
        return Err(BridgeError { status: 403, message: "Desktop route is not allowlisted.".to_string() });
    }
    if body.len() > MAX_REQUEST_BODY_BYTES { return Err(BridgeError::payload_too_large()); }
    if let Some(h) = handle && h.is_cancelled() {
        return Err(BridgeError { status: 499, message: "Request cancelled.".to_string() });
    }
    let mut stream = TcpStream::connect_timeout(&backend_socket_addr(port), CONNECT_TIMEOUT)
        .map_err(|err| map_io_error(err, Some(port)))?;
    stream.set_read_timeout(Some(if handle.is_some() { LIVE_STREAM_TIMEOUT } else { REQUEST_TIMEOUT }))
        .map_err(|err| map_io_error(err, Some(port)))?;
    stream.set_write_timeout(Some(CONNECT_TIMEOUT)).map_err(|err| map_io_error(err, Some(port)))?;
    if let Some(h) = handle && !h.attach(&stream) {
        return Err(BridgeError { status: 499, message: "Request cancelled.".to_string() });
    }
    let header = format_live_http_request(method, path, port, body, accept);
    stream.write_all(header.as_bytes()).and_then(|_| stream.write_all(body.as_bytes())).and_then(|_| stream.flush())
        .map_err(|err| map_io_error(err, Some(port)))?;
    Ok(BufReader::with_capacity(STREAM_READ_BUF_SIZE, stream))
}

pub fn forward_live_json_request(port: u16, method: &str, path: &str, body: &str) -> Result<BridgeResponse, BridgeError> {
    if !is_allowed_live_route(method, path) || is_live_events_route(method, path) {
        return Err(BridgeError { status: 403, message: "Desktop route is not allowlisted.".to_string() });
    }
    let mut reader = open_live_request(method, path, port, body, "application/json", None)?;
    let head = read_response_head(&mut reader)?;
    let mut raw = Vec::new();
    let on_bytes = |chunk: &[u8]| { raw.extend_from_slice(chunk); Ok(()) };
    if head.chunked { read_chunked_body(&mut reader, MAX_JSON_RESPONSE_BYTES, on_bytes)?; }
    else { read_sized_or_eof_body(&mut reader, head.content_length, MAX_JSON_RESPONSE_BYTES, on_bytes)?; }
    let body = String::from_utf8(raw).map_err(|_| BridgeError::bad_gateway("Non-UTF-8 response from local Sift backend."))?;
    Ok(BridgeResponse { status: head.status, content_type: head.content_type, cache_control: head.cache_control, x_content_type_options: head.x_content_type_options, body })
}

fn open_loopback_request(
    endpoint: PilotEndpoint,
    port: u16,
    body: &str,
    handle: Option<&StreamHandle>,
) -> Result<BufReader<TcpStream>, BridgeError> {
    if body.len() > MAX_REQUEST_BODY_BYTES {
        return Err(BridgeError::payload_too_large());
    }
    if let Some(h) = handle
        && h.is_cancelled()
    {
        return Err(BridgeError {
            status: 499,
            message: "Request cancelled.".to_string(),
        });
    }

    let addr = backend_socket_addr(port);
    let mut stream =
        TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).map_err(|err| map_io_error(err, Some(port)))?;
    stream
        .set_read_timeout(Some(REQUEST_TIMEOUT))
        .map_err(|err| map_io_error(err, Some(port)))?;
    stream
        .set_write_timeout(Some(CONNECT_TIMEOUT))
        .map_err(|err| map_io_error(err, Some(port)))?;

    if let Some(h) = handle
        && !h.attach(&stream)
    {
        return Err(BridgeError {
            status: 499,
            message: "Request cancelled.".to_string(),
        });
    }

    let header = format_http_request(endpoint, port, body);
    stream
        .write_all(header.as_bytes())
        .and_then(|_| stream.write_all(body.as_bytes()))
        .and_then(|_| stream.flush())
        .map_err(|err| map_io_error(err, Some(port)))?;

    Ok(BufReader::with_capacity(STREAM_READ_BUF_SIZE, stream))
}

/// Sends a non-streaming `POST /api/pilot` request to the loopback Sift backend.
pub fn forward_json_request(port: u16, body: &str) -> Result<BridgeResponse, BridgeError> {
    let mut reader = open_loopback_request(PilotEndpoint::Pilot, port, body, None)?;
    let head = read_response_head(&mut reader)?;
    let mut raw = Vec::new();
    let max_bytes = PilotEndpoint::Pilot.max_response_bytes();
    let on_bytes = |chunk: &[u8]| {
        raw.extend_from_slice(chunk);
        Ok(())
    };
    if head.chunked {
        read_chunked_body(&mut reader, max_bytes, on_bytes)?;
    } else {
        read_sized_or_eof_body(&mut reader, head.content_length, max_bytes, on_bytes)?;
    }
    let response_body = String::from_utf8(raw)
        .map_err(|_| BridgeError::bad_gateway("Non-UTF-8 response from local Sift backend."))?;
    Ok(BridgeResponse {
        status: head.status,
        content_type: head.content_type,
        cache_control: head.cache_control,
        x_content_type_options: head.x_content_type_options,
        body: response_body,
    })
}

/// Streams a `POST /api/pilot/openui` request incrementally from the loopback Sift backend.
pub fn forward_streaming_request<F: FnMut(StreamEvent)>(
    port: u16,
    body: &str,
    handle: &StreamHandle,
    mut emit: F,
) {
    let mut reader = match open_loopback_request(PilotEndpoint::PilotOpenUi, port, body, Some(handle)) {
        Ok(r) => r,
        Err(err) => {
            if !handle.is_cancelled() {
                emit(StreamEvent::Error {
                    status: err.status,
                    message: err.message,
                    after_headers: false,
                });
            }
            handle.clear_socket();
            return;
        }
    };

    let head = match read_response_head(&mut reader) {
        Ok(h) => h,
        Err(err) => {
            if !handle.is_cancelled() {
                emit(StreamEvent::Error {
                    status: err.status,
                    message: err.message,
                    after_headers: false,
                });
            }
            handle.clear_socket();
            return;
        }
    };

    emit(StreamEvent::Headers {
        status: head.status,
        content_type: head.content_type,
        cache_control: head.cache_control,
        x_content_type_options: head.x_content_type_options,
    });

    let mut decoder = Utf8StreamDecoder::default();
    let max_bytes = PilotEndpoint::PilotOpenUi.max_response_bytes();
    let on_bytes = |chunk: &[u8]| {
        if handle.is_cancelled() {
            return Err(BridgeError {
                status: 499,
                message: "Request cancelled.".to_string(),
            });
        }
        let text = decoder.push(chunk);
        if !text.is_empty() {
            emit(StreamEvent::Chunk(text));
        }
        Ok(())
    };

    let read_result = if head.chunked {
        read_chunked_body(&mut reader, max_bytes, on_bytes)
    } else {
        read_sized_or_eof_body(&mut reader, head.content_length, max_bytes, on_bytes)
    };

    handle.clear_socket();

    match read_result {
        Ok(()) => {
            let tail = decoder.finish();
            if !tail.is_empty() && !handle.is_cancelled() {
                emit(StreamEvent::Chunk(tail));
            }
            if !handle.is_cancelled() {
                emit(StreamEvent::End);
            }
        }
        Err(err) => {
            if !handle.is_cancelled() {
                emit(StreamEvent::Error {
                    status: err.status,
                    message: err.message,
                    after_headers: true,
                });
            }
        }
    }
}

/// Replays the live investigation SSE route through the same bounded, cancellable channel.
pub fn forward_live_events_stream<F: FnMut(StreamEvent)>(
    port: u16,
    path: &str,
    handle: &StreamHandle,
    mut emit: F,
) {
    let mut reader = match open_live_request("GET", path, port, "", "text/event-stream", Some(handle)) {
        Ok(reader) => reader,
        Err(err) => {
            if !handle.is_cancelled() { emit(StreamEvent::Error { status: err.status, message: err.message, after_headers: false }); }
            handle.clear_socket();
            return;
        }
    };
    let head = match read_response_head(&mut reader) {
        Ok(head) => head,
        Err(err) => {
            if !handle.is_cancelled() { emit(StreamEvent::Error { status: err.status, message: err.message, after_headers: false }); }
            handle.clear_socket();
            return;
        }
    };
    emit(StreamEvent::Headers { status: head.status, content_type: head.content_type, cache_control: head.cache_control, x_content_type_options: head.x_content_type_options });
    let mut decoder = Utf8StreamDecoder::default();
    let on_bytes = |chunk: &[u8]| {
        if handle.is_cancelled() { return Err(BridgeError { status: 499, message: "Request cancelled.".to_string() }); }
        let text = decoder.push(chunk);
        if !text.is_empty() { emit(StreamEvent::Chunk(text)); }
        Ok(())
    };
    let read_result = if head.chunked {
        read_chunked_body(&mut reader, MAX_STREAM_RESPONSE_BYTES, on_bytes)
    } else {
        read_sized_or_eof_body(&mut reader, head.content_length, MAX_STREAM_RESPONSE_BYTES, on_bytes)
    };
    handle.clear_socket();
    match read_result {
        Ok(()) => {
            let tail = decoder.finish();
            if !tail.is_empty() && !handle.is_cancelled() { emit(StreamEvent::Chunk(tail)); }
            if !handle.is_cancelled() { emit(StreamEvent::End); }
        }
        Err(err) => if !handle.is_cancelled() { emit(StreamEvent::Error { status: err.status, message: err.message, after_headers: true }); },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    fn read_http_request(stream: &mut TcpStream) -> String {
        let mut reader = BufReader::new(stream.try_clone().expect("clone stream"));
        let mut headers = String::new();
        let mut content_length = 0usize;
        loop {
            let mut line = String::new();
            let n = reader.read_line(&mut line).expect("read header line");
            if n == 0 || line == "\r\n" || line == "\n" {
                break;
            }
            if let Some((k, v)) = line.split_once(':')
                && k.trim().eq_ignore_ascii_case("content-length")
            {
                content_length = v.trim().parse().expect("content-length");
            }
            headers.push_str(&line);
        }
        let mut body = vec![0u8; content_length];
        if content_length > 0 {
            reader.read_exact(&mut body).expect("read body");
        }
        format!("{headers}\r\n{}", String::from_utf8_lossy(&body))
    }

    #[test]
    fn validates_tauri_webview_origins_strictly() {
        let allowed = [
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "https://tauri.localhost/index.html",
        ];
        for raw in allowed {
            let url = tauri::Url::parse(raw).unwrap();
            assert!(is_allowed_webview_origin(&url), "expected allowed: {raw}");
        }

        let denied = [
            "http://localhost:1420/",
            "http://127.0.0.1:1420/",
            "http://localhost/",
            "http://127.0.0.1:8787/",
            "https://example.com/",
            "tauri://evil.example/",
            "tauri://localhost:9999/",
            "http://tauri.localhost:8080/",
            "file:///tmp/index.html",
        ];
        for raw in denied {
            let url = tauri::Url::parse(raw).unwrap();
            assert!(!is_allowed_webview_origin(&url), "expected denied: {raw}");
        }
    }

    #[test]
    fn parses_backend_port_strictly() {
        assert_eq!(parse_backend_port(None).unwrap(), 8787);
        assert_eq!(parse_backend_port(Some("")).unwrap(), 8787);
        assert_eq!(parse_backend_port(Some(" 9123 ")).unwrap(), 9123);
        assert!(parse_backend_port(Some("0")).is_err());
        assert!(parse_backend_port(Some("65536")).is_err());
        assert!(parse_backend_port(Some("127.0.0.1:8787")).is_err());
        assert!(parse_backend_port(Some("http://evil.com")).is_err());
        assert!(parse_backend_port(Some("-1")).is_err());
    }

    #[test]
    fn validates_request_ids_and_body_bounds() {
        assert!(is_valid_request_id("req_1-abc"));
        assert!(!is_valid_request_id(""));
        assert!(!is_valid_request_id("req/../../etc"));
        assert!(!is_valid_request_id(&"a".repeat(65)));
        assert!(validate_request_body("{}").is_ok());
        assert!(validate_request_body(&"x".repeat(MAX_REQUEST_BODY_BYTES + 1)).is_err());
    }

    #[test]
    fn allowlists_only_live_routes_and_bounded_event_replay_query() {
        for (method, path) in [
            ("POST", "/runs/propose"),
            ("PATCH", "/runs/plan-1/plan"),
            ("POST", "/runs/approve"),
            ("POST", "/runs/execute"),
            ("GET", "/runs"),
            ("GET", "/runs/run:agent-1"),
            ("POST", "/runs/run:agent-1/cancel"),
            ("GET", "/runs/run:agent-1/anchors/anc:1"),
            ("GET", "/runs/run:agent-1/events?after=12"),
            ("GET", "/runs/run:agent-1/trace"),
        ] {
            assert!(is_allowed_live_route(method, path), "allowed {method} {path}");
        }
        for (method, path) in [
            ("PUT", "/runs/execute"),
            ("POST", "/runs/run:agent-1/events"),
            ("GET", "/runs/run:agent-1/events?after=-1"),
            ("GET", "/runs/run:agent-1/events?after=1&url=https://evil"),
            ("GET", "/runs/../etc/passwd"),
            ("GET", "/runs/run%2Fother"),
            ("GET", "http://evil.example/runs"),
        ] {
            assert!(!is_allowed_live_route(method, path), "denied {method} {path}");
        }
    }

    #[test]
    fn decodes_split_multibyte_utf8_across_chunks() {
        let mut decoder = Utf8StreamDecoder::default();
        let sample = "K2-18 b → … 🧪 done";
        let bytes = sample.as_bytes();
        let mut out = String::new();
        for b in bytes {
            out.push_str(&decoder.push(&[*b]));
        }
        out.push_str(&decoder.finish());
        assert_eq!(out, sample);
    }

    #[test]
    fn forwards_json_pilot_request_with_expected_loopback_headers() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let req = read_http_request(&mut stream);
            assert!(req.starts_with("POST /api/pilot HTTP/1.1\r\n"));
            assert!(req.contains(&format!("Host: 127.0.0.1:{port}\r\n")));
            assert!(req.contains("Origin: http://127.0.0.1:1420\r\n"));
            assert!(req.contains("Content-Type: application/json\r\n"));
            assert!(req.ends_with("{\"input\":\"hi\",\"history\":[]}"));
            let body = r#"[{"type":"TOOL_CALL_START","toolCallId":"1","toolCallName":"visualize"}]"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(resp.as_bytes()).unwrap();
        });

        let result = forward_json_request(port, r#"{"input":"hi","history":[]}"#).unwrap();
        server.join().unwrap();
        assert_eq!(result.status, 200);
        assert!(result.content_type.starts_with("application/json"));
        assert!(result.body.contains("TOOL_CALL_START"));
    }

    #[test]
    fn forwards_live_patch_and_replays_event_stream_from_allowlisted_path() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let req = read_http_request(&mut stream);
            assert!(req.starts_with("PATCH /runs/plan-1/plan HTTP/1.1\r\n"));
            assert!(req.contains("Origin: http://127.0.0.1:1420\r\n"));
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}").unwrap();
        });
        let response = forward_live_json_request(port, "PATCH", "/runs/plan-1/plan", "{}").unwrap();
        assert_eq!(response.status, 200);
        assert_eq!(response.body, "{}");
        server.join().unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let sse = b"id: 2\nevent: research\ndata: {\"sequence\":2}\n\nevent: done\ndata: {\"lastSequence\":2}\n\n";
        let sse = sse.to_vec();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let req = read_http_request(&mut stream);
            assert!(req.starts_with("GET /runs/run:agent-1/events?after=1 HTTP/1.1\r\n"));
            assert!(req.contains("Accept: text/event-stream\r\n"));
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n", sse.len()).unwrap();
            stream.write_all(&sse).unwrap();
            stream.write_all(b"\r\n0\r\n\r\n").unwrap();
        });
        let handle = StreamHandle::new();
        let mut output = String::new();
        let mut ended = false;
        forward_live_events_stream(port, "/runs/run:agent-1/events?after=1", &handle, |event| match event {
            StreamEvent::Chunk(text) => output.push_str(&text),
            StreamEvent::End => ended = true,
            StreamEvent::Error { message, .. } => panic!("unexpected stream error: {message}"),
            StreamEvent::Headers { status, .. } => assert_eq!(status, 200),
        });
        assert!(output.contains("id: 2"));
        assert!(output.contains("lastSequence"));
        assert!(ended);
        server.join().unwrap();
    }

    #[test]
    fn streams_chunked_openui_incrementally_with_split_utf8() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();

        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let req = read_http_request(&mut stream);
            assert!(req.starts_with("POST /api/pilot/openui HTTP/1.1\r\n"));
            assert!(req.contains("Accept: text/plain\r\n"));
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\n\
                      Content-Type: text/plain; charset=utf-8\r\n\
                      Cache-Control: no-store\r\n\
                      X-Content-Type-Options: nosniff\r\n\
                      Transfer-Encoding: chunked\r\n\
                      \r\n",
                )
                .unwrap();
            // First chunk includes leading two bytes of 3-byte UTF-8 arrow '→' (E2 86 92).
            let chunk1: &[u8] = b"root = Stack([\xe2\x86";
            write!(stream, "{:x}\r\n", chunk1.len()).unwrap();
            stream.write_all(chunk1).unwrap();
            stream.write_all(b"\r\n").unwrap();
            stream.flush().unwrap();

            // Wait until the bridge proves it delivered chunk1 before chunk2 is sent.
            release_rx.recv().unwrap();

            let chunk2: &[u8] = b"\x92])";
            write!(stream, "{:x}\r\n", chunk2.len()).unwrap();
            stream.write_all(chunk2).unwrap();
            stream.write_all(b"\r\n0\r\n\r\n").unwrap();
            stream.flush().unwrap();
        });

        let handle = StreamHandle::new();
        let mut events = Vec::new();
        let mut released = false;
        forward_streaming_request(port, r#"{"input":"hi","history":[],"libraryPrompt":"x"}"#, &handle, |ev| {
            if !released && matches!(ev, StreamEvent::Chunk(_)) {
                released = true;
                release_tx.send(()).unwrap();
            }
            events.push(ev);
        });
        server.join().unwrap();

        assert!(released, "first chunk must arrive before second chunk is released");
        assert!(matches!(
            &events[0],
            StreamEvent::Headers { status: 200, cache_control: Some(cc), x_content_type_options: Some(nosniff), .. }
            if cc == "no-store" && nosniff == "nosniff"
        ));
        let full_text: String = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::Chunk(s) => Some(s.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(full_text, "root = Stack([→])");
        assert_eq!(events.last(), Some(&StreamEvent::End));
    }

    #[test]
    fn reports_unreachable_backend_clearly_without_faking_data() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let err = forward_json_request(port, r#"{"input":"hi","history":[]}"#).unwrap_err();
        assert_eq!(err.status, 503);
        assert!(err.message.contains(&format!("127.0.0.1:{port}")));
        assert!(err.message.contains("npm run start"));
    }

    #[test]
    fn cancellation_closes_upstream_socket_immediately() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (started_tx, started_rx) = std::sync::mpsc::channel::<()>();

        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _req = read_http_request(&mut stream);
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nroot\r\n",
                )
                .unwrap();
            stream.flush().unwrap();
            started_tx.send(()).unwrap();
            // Hold open until client shuts down.
            let mut buf = [0u8; 16];
            let _ = stream.read(&mut buf);
        });

        let handle = StreamHandle::new();
        let cancel_handle = Arc::clone(&handle);
        let canceler = thread::spawn(move || {
            started_rx.recv().unwrap();
            thread::sleep(Duration::from_millis(25));
            cancel_handle.cancel();
        });

        let mut saw_end = false;
        let mut saw_chunk = false;
        let start = std::time::Instant::now();
        forward_streaming_request(port, r#"{"input":"hi","history":[],"libraryPrompt":"x"}"#, &handle, |ev| {
            if matches!(ev, StreamEvent::Chunk(_)) {
                saw_chunk = true;
            }
            if matches!(ev, StreamEvent::End) {
                saw_end = true;
            }
        });
        let elapsed = start.elapsed();
        canceler.join().unwrap();
        server.join().unwrap();

        assert!(saw_chunk);
        assert!(!saw_end, "cancelled stream must not emit End");
        assert!(elapsed < Duration::from_secs(2), "cancel should unblock quickly: {elapsed:?}");
    }

    #[test]
    fn preserves_non_2xx_error_responses_for_frontend() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _req = read_http_request(&mut stream);
            let body = r#"{"error":"Rate limit exceeded"}"#;
            let resp = format!(
                "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(resp.as_bytes()).unwrap();
        });

        let handle = StreamHandle::new();
        let mut events = Vec::new();
        forward_streaming_request(port, r#"{"input":"hi","history":[],"libraryPrompt":"x"}"#, &handle, |ev| {
            events.push(ev);
        });
        server.join().unwrap();

        assert!(matches!(
            &events[0],
            StreamEvent::Headers { status: 429, .. }
        ));
        assert!(matches!(
            &events[1],
            StreamEvent::Chunk(s) if s.contains("Rate limit exceeded")
        ));
        assert_eq!(events.last(), Some(&StreamEvent::End));
    }

    #[test]
    fn rejects_invalid_content_length_and_oversized_chunks() {
        let bad = b"HTTP/1.1 200 OK\r\nContent-Length: nope\r\n\r\n";
        let mut reader = BufReader::new(&bad[..]);
        assert!(read_response_head(&mut reader).is_err());

        let huge = b"100000\r\nabc\r\n0\r\n\r\n";
        let mut chunk_reader = BufReader::new(&huge[..]);
        let err = read_chunked_body(&mut chunk_reader, 1024, |_| Ok(())).unwrap_err();
        assert_eq!(err.status, 502);
    }

    #[test]
    fn emits_mid_stream_error_when_chunked_body_truncates() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _req = read_http_request(&mut stream);
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nroot\r\n",
                )
                .unwrap();
            stream.flush().unwrap();
            drop(stream);
        });

        let handle = StreamHandle::new();
        let mut events = Vec::new();
        forward_streaming_request(port, r#"{"input":"hi","history":[],"libraryPrompt":"x"}"#, &handle, |ev| {
            events.push(ev);
        });
        server.join().unwrap();

        assert!(matches!(events.first(), Some(StreamEvent::Headers { status: 200, .. })));
        assert!(matches!(events.last(), Some(StreamEvent::Error { after_headers: true, .. })));
    }
}
