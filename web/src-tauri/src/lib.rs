mod bridge;

use std::sync::Arc;

use tauri::Manager;

use bridge::{
    ActiveStreams, BridgeError, BridgeResponse, StreamEvent, StreamHandle, forward_json_request,
    forward_live_events_stream, forward_live_json_request, forward_streaming_request,
    is_allowed_live_route, is_allowed_webview_origin, is_live_events_route, is_valid_request_id,
    resolve_backend_port, validate_request_body,
};

const PILOT_BRIDGE_SCRIPT: &str = include_str!("bridge.js");

fn ensure_allowed_caller(webview: &tauri::Webview) -> Result<(), String> {
    let url = webview
        .url()
        .map_err(|_| "Could not verify caller origin.".to_string())?;
    if !is_allowed_webview_origin(&url) {
        return Err("Local desktop origin only.".to_string());
    }
    Ok(())
}

fn error_to_response(err: BridgeError) -> BridgeResponse {
    let body = format!(
        "{{\"error\":{}}}",
        serde_json_escape(&err.message)
    );
    BridgeResponse {
        status: err.status,
        content_type: "application/json; charset=utf-8".to_string(),
        cache_control: Some("no-store".to_string()),
        x_content_type_options: Some("nosniff".to_string()),
        body,
    }
}

fn serde_json_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

struct StreamRegistryGuard {
    streams: Arc<ActiveStreams>,
    request_id: String,
}

impl Drop for StreamRegistryGuard {
    fn drop(&mut self) {
        self.streams.remove(&self.request_id);
    }
}

#[tauri::command]
async fn pilot_request(webview: tauri::Webview, body: String) -> Result<BridgeResponse, String> {
    ensure_allowed_caller(&webview)?;
    if validate_request_body(&body).is_err() {
        return Ok(error_to_response(BridgeError::payload_too_large()));
    }
    let port = match resolve_backend_port() {
        Ok(p) => p,
        Err(msg) => return Ok(error_to_response(BridgeError::bad_gateway(&msg))),
    };
    let result = tauri::async_runtime::spawn_blocking(move || forward_json_request(port, &body))
        .await
        .map_err(|_| "Desktop bridge worker failed.".to_string())?;
    match result {
        Ok(resp) => Ok(resp),
        Err(err) => Ok(error_to_response(err)),
    }
}

#[tauri::command]
async fn live_request(webview: tauri::Webview, method: String, path: String, body: String) -> Result<BridgeResponse, String> {
    ensure_allowed_caller(&webview)?;
    if !is_allowed_live_route(&method, &path) || is_live_events_route(&method, &path) {
        return Err("Desktop route is not allowlisted.".to_string());
    }
    if validate_request_body(&body).is_err() { return Ok(error_to_response(BridgeError::payload_too_large())); }
    let port = match resolve_backend_port() {
        Ok(port) => port,
        Err(message) => return Ok(error_to_response(BridgeError::bad_gateway(&message))),
    };
    let result = tauri::async_runtime::spawn_blocking(move || forward_live_json_request(port, &method, &path, &body))
        .await.map_err(|_| "Desktop bridge worker failed.".to_string())?;
    match result { Ok(response) => Ok(response), Err(err) => Ok(error_to_response(err)) }
}

#[tauri::command]
fn live_events_stream(
    webview: tauri::Webview,
    state: tauri::State<'_, Arc<ActiveStreams>>,
    request_id: String,
    path: String,
    on_event: tauri::ipc::Channel<StreamEvent>,
) -> Result<(), String> {
    ensure_allowed_caller(&webview)?;
    if !is_valid_request_id(&request_id) { return Err("Invalid stream request ID.".to_string()); }
    if !is_live_events_route("GET", &path) {
        return Err("Desktop stream route is not allowlisted.".to_string());
    }
    let port = match resolve_backend_port() {
        Ok(port) => port,
        Err(message) => {
            let _ = on_event.send(StreamEvent::Error { status: 502, message, after_headers: false });
            return Ok(());
        }
    };
    let streams = Arc::clone(state.inner());
    let handle = StreamHandle::new();
    if let Err(err) = streams.register(request_id.clone(), Arc::clone(&handle)) {
        let _ = on_event.send(StreamEvent::Error { status: err.status, message: err.message, after_headers: false });
        return Ok(());
    }
    let handle_for_send = Arc::clone(&handle);
    std::thread::spawn(move || {
        let _guard = StreamRegistryGuard { streams, request_id };
        forward_live_events_stream(port, &path, &handle, |event| {
            if on_event.send(event).is_err() { handle_for_send.cancel(); }
        });
    });
    Ok(())
}

#[tauri::command]
fn pilot_openui_stream(
    webview: tauri::Webview,
    state: tauri::State<'_, Arc<ActiveStreams>>,
    request_id: String,
    body: String,
    on_event: tauri::ipc::Channel<StreamEvent>,
) -> Result<(), String> {
    ensure_allowed_caller(&webview)?;
    if !is_valid_request_id(&request_id) {
        return Err("Invalid stream request ID.".to_string());
    }
    if validate_request_body(&body).is_err() {
        let _ = on_event.send(StreamEvent::Error {
            status: 413,
            message: "Request body too large".to_string(),
            after_headers: false,
        });
        return Ok(());
    }
    let port = match resolve_backend_port() {
        Ok(p) => p,
        Err(msg) => {
            let _ = on_event.send(StreamEvent::Error {
                status: 502,
                message: msg,
                after_headers: false,
            });
            return Ok(());
        }
    };

    let streams = Arc::clone(state.inner());
    let handle = StreamHandle::new();
    if let Err(err) = streams.register(request_id.clone(), Arc::clone(&handle)) {
        let _ = on_event.send(StreamEvent::Error {
            status: err.status,
            message: err.message,
            after_headers: false,
        });
        return Ok(());
    }

    let handle_for_send = Arc::clone(&handle);
    std::thread::spawn(move || {
        let _guard = StreamRegistryGuard {
            streams,
            request_id,
        };
        forward_streaming_request(port, &body, &handle, |event| {
            if on_event.send(event).is_err() {
                handle_for_send.cancel();
            }
        });
    });

    Ok(())
}

#[tauri::command]
fn pilot_cancel(
    webview: tauri::Webview,
    state: tauri::State<'_, Arc<ActiveStreams>>,
    request_id: String,
) -> Result<bool, String> {
    ensure_allowed_caller(&webview)?;
    if !is_valid_request_id(&request_id) {
        return Err("Invalid stream request ID.".to_string());
    }
    Ok(state.cancel(&request_id))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let streams = Arc::new(ActiveStreams::default());
    let app = tauri::Builder::default()
        .manage(Arc::clone(&streams))
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            pilot_request,
            live_request,
            live_events_stream,
            pilot_openui_stream,
            pilot_cancel
        ])
        .setup(|app| {
            let main_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .ok_or("Missing main window configuration in tauri.conf.json")?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), main_config)?
                .initialization_script(PILOT_BRIDGE_SCRIPT)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(move |app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            app_handle.state::<Arc<ActiveStreams>>().cancel_all();
        }
    });
}
