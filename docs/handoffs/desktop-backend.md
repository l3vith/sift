# Desktop Backend Bridge Handoff (`web/src-tauri/`)

Date: 2026-12-29 · Scope: packaged Tauri desktop connection to local Sift backend (`/api/pilot` and streaming `/api/pilot/openui`)

## Decision & Architecture

**Chosen approach**: explicit local loopback backend bridge over **Tauri IPC + `tauri::ipc::Channel`** inside `web/src-tauri/`, keeping the packaged webview on its native Tauri origin (`tauri://localhost` on macOS/Linux, `http://tauri.localhost` / `https://tauri.localhost` on Windows).

**Why not a standalone bundled backend?**
- `backend/dist` is `2.0 MiB`, but `backend/node_modules` is `126 MiB` (`pdfjs-dist`, `cheerio`), there is no bundled Node.js runtime or single-file compiled backend binary in the repo, and live `/api/pilot` + `/api/pilot/openui` also require the user's locally authenticated `codex` CLI (`/opt/homebrew/bin/codex`).
- Bundling Node.js + `backend/node_modules` would add >200 MiB, signing complexity, and conflict with concurrently owned `backend/`.
- No secrets (`.env`, API keys, provider tokens) are embedded in the desktop binary or config.

**Why Tauri IPC + `Channel` instead of a listening localhost proxy port?**
- Opens **zero** new listening TCP proxy ports.
- Requires **zero** `remote.urls` entries or wildcard capabilities (`capabilities.json` stays `"local": true`, `"windows": ["main"]`).
- Preserves true **incremental chunked streaming** for `POST /api/pilot/openui` via `tauri::ipc::Channel<StreamEvent>` feeding a Web `ReadableStream`.
- Supports immediate **abort/cancellation** (`AbortSignal` and `ReadableStream.cancel()` → `pilot_cancel` → `TcpStream::shutdown(Shutdown::Both)` → upstream socket closes immediately, triggering backend `res.once("close")` teardown).
- Requires **zero edits** to `backend/`, `web/src/`, or `web/vite.config.ts` (browser dev proxy stays untouched).
- Adds **zero new Cargo crates** (`Cargo.lock` diff is a single `+ "serde",` dependency edge on already-locked `serde 1.0.230`).

## Changed / Added Files

- [web/src-tauri/src/bridge.rs](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/src/bridge.rs) (new): pure Rust loopback HTTP/1.1 client with strict route allowlist (`POST /api/pilot`, `POST /api/pilot/openui`), hardcoded `127.0.0.1` host, validated optional `SIFT_DESKTOP_BACKEND_PORT` (`1..=65535`, default `8787`), caller origin validator (`is_allowed_webview_origin`), request ID validation, `1 MiB` request body cap, bounded header/body sizes (`16 KiB` headers, `1 MiB` JSON / `256 KiB` stream), `Transfer-Encoding: chunked` and `Content-Length`/EOF streaming parser, split multi-byte UTF-8 carry decoder (`Utf8StreamDecoder`), `StreamHandle` + `ActiveStreams` registry (max 8 concurrent streams) with socket-shutdown cancellation, and 11 unit + loopback mock HTTP/1.1 tests.
- [web/src-tauri/src/bridge.js](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/src/bridge.js) (new): origin-guarded `initialization_script` embedded via `include_str!("bridge.js")`. Activates only on the packaged Tauri origin (handles both standard `origin` and WKWebView opaque `origin === "null"` strictly when `protocol === "tauri:" && hostname === "localhost" && !port`). Leaves `http://localhost:1420` browser/Tauri dev untouched. Intercepts only exact same-origin `POST /api/pilot` and `POST /api/pilot/openui` with no query/hash and exact `Content-Type: application/json`; enforces `1 MiB` body cap; mirrors Tauri `Channel` reordering and callback cleanup; forwards `AbortSignal` / `ReadableStream.cancel()` to `pilot_cancel`.
- [web/src-tauri/src/lib.rs](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/src/lib.rs) (edited): registers `pilot_request`, `pilot_openui_stream`, `pilot_cancel` commands with `ensure_allowed_caller(&webview)`, manages `Arc<ActiveStreams>`, creates the `"main"` window programmatically in `.setup()` from `tauri.conf.json` with `.initialization_script(PILOT_BRIDGE_SCRIPT)`, and cancels active streams on `RunEvent::Exit`.
- [web/src-tauri/build.rs](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/build.rs) (edited): locks down commands via `tauri_build::AppManifest::new().commands(&["pilot_request", "pilot_openui_stream", "pilot_cancel"])`.
- [web/src-tauri/capabilities/default.json](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/capabilities/default.json) (edited): explicitly grants only `core:default`, `opener:default`, `allow-pilot-request`, `allow-pilot-openui-stream`, `allow-pilot-cancel` to `windows: ["main"]`.
- [web/src-tauri/tauri.conf.json](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/tauri.conf.json) (edited): sets `"create": false` on `"main"` window so `.setup()` attaches `initialization_script` before any document script executes; replaces `"csp": null` with a restrictive CSP (`default-src 'self'`, `connect-src ipc: http://ipc.localhost`, `font-src 'self'`, `img-src 'self' data:`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `object-src 'none'`, `base-uri 'self'`).
- [web/src-tauri/Cargo.toml](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/Cargo.toml) & [web/src-tauri/Cargo.lock](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/Cargo.lock) (edited): added direct dependency `serde = { version = "1", features = ["derive"] }` (already present in `Cargo.lock`).
- [web/src-tauri/.gitignore](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/.gitignore) (edited): ignores `/permissions/autogenerated` generated by `tauri-build`.
- [web/src-tauri/scripts/test-bridge-shim.mjs](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/scripts/test-bridge-shim.mjs) (new): 8 offline Node tests covering `bridge.js` origin guards (including WKWebView opaque `"null"` handling), exact path/method/content-type/size checks, `pilot_request`, incremental out-of-order `Channel` streaming + callback cleanup, pre-stream & mid-stream errors, and `AbortSignal` cancellation.
- [web/src-tauri/scripts/check-backend.mjs](file:///Users/smit/Desktop/Projects/hackathon/web/src-tauri/scripts/check-backend.mjs) (new): lightweight loopback `/health` check helper honoring `SIFT_DESKTOP_BACKEND_PORT` (default `8787`).

Unchanged (not owned): `backend/`, `web/src/`, `web/vite.config.ts` (already had concurrent Vite proxy edit; left untouched), `web/package.json`. Existing servers (`127.0.0.1:8787`, `[::1]:1420`) were not stopped.

## Security Notes & Origin Check Disclosure

1. **No backend origin relaxation**: `backend/src/main.ts` was not edited and continues to reject `Origin: tauri://localhost`, `Origin: https://evil.example`, and `Content-Type: application/json; charset=utf-8` with `403` (verified live against `127.0.0.1:8787`).
2. **How the bridge authenticates to `backend/src/main.ts`**: the Rust bridge enforces Tauri Runtime Authority (`AppManifest::commands` + `capabilities/default.json`), verifies `webview.url()` is the packaged Tauri origin, restricts method/path/content-type/size, drops all caller headers, and opens a direct `127.0.0.1:<port>` TCP socket presenting `Origin: http://127.0.0.1:1420` (matching the existing backend allowlist).
   - **Follow-up for backend owner**: replace this dev-origin match with an explicit desktop handshake/session token (or dedicated desktop loopback endpoint authenticated by a per-launch token passed at spawn time) once desktop and backend integration converge.
3. **No arbitrary proxy**: only `POST /api/pilot` and `POST /api/pilot/openui` can cross IPC; host is hardcoded to `127.0.0.1`; redirects are never followed; `SIFT_DESKTOP_BACKEND_PORT` accepts only integers `1..=65535`.
4. **No fake data on failure**: if `127.0.0.1:8787` is unreachable, the bridge returns `503` JSON `{"error":"Local Sift backend is not reachable on 127.0.0.1:8787. Start it in backend/ with: npm run start"}`.
5. **No embedded secrets**: zero API keys or `.env` values are compiled into the desktop binary.

## Prerequisites for Packaged Desktop

1. **Local backend running** (required for live `OpenUI` and `AG-UI` modes; `Sample` mode remains offline):
   ```sh
   cd backend && npm run start
   ```
   Optional port override (host remains hardcoded to `127.0.0.1`):
   ```sh
   SIFT_DESKTOP_BACKEND_PORT=8787 /path/to/sift
   ```
   Quick health check helper:
   ```sh
   node web/src-tauri/scripts/check-backend.mjs
   ```
2. **Local authenticated `codex` CLI** (for backend `/api/pilot` and `/api/pilot/openui` routes).
3. **Rust toolchain** (for building from source). Note: at session start `/Users/smit/.rustup` had no installed toolchains (prior `target/.rustc_info.json` showed `rustc 1.100.0`). Installed `stable-aarch64-apple-darwin` minimal profile (`rustc 1.101.0`, `cargo 1.101.0`) to run native tests and build.

## Verification Run

| Check | Command | Result |
|---|---|---|
| Bridge JS shim tests (offline mock) | `node --test web/src-tauri/scripts/test-bridge-shim.mjs` | **exit 0** · 8/8 passed (caught & fixed WKWebView `new URL("/api/pilot", "tauri://localhost").origin === "null"` bug) |
| Backend loopback health helper | `node web/src-tauri/scripts/check-backend.mjs` | **exit 0** · `OK: sift-backend reachable at 127.0.0.1:8787` |
| Existing web tests (browser dev untouched) | `npm --prefix web test` | **exit 0** · 21/21 passed |
| Rust bridge unit + loopback mock HTTP tests | `cargo test --offline --manifest-path web/src-tauri/Cargo.toml` | **exit 0** · 11/11 passed (0.07s; zero warnings; real `TcpListener` chunked streaming, split UTF-8 `→`, immediate socket cancellation, `429` error pass-through, `503` unreachable, `502` truncation/oversized chunk) |
| Tauri CLI build | `npm --prefix web run tauri -- build --debug --no-bundle` | **blocked by concurrent `web/src/` WIP** · `beforeBuildCommand` (`tsc && vite build`) exited 2 on `src/Workspace.tsx:81` (`Orientation` type mismatch; not owned, not edited) |
| Native Tauri debug binary build (offline) | `cargo build --offline --manifest-path web/src-tauri/Cargo.toml` | **exit 0** · built `web/src-tauri/target/debug/sift` (31,250,568 bytes) using existing `web/dist/`; generated `capabilities.json` verified (`"local":true,"windows":["main"]`, only 5 explicit permissions) |
| Backend negative origin checks (no model call) | `curl` `POST /api/pilot` and `/api/pilot/openui` against `127.0.0.1:8787` | `tauri://localhost` → `403`, `https://evil.example` → `403`, `application/json; charset=utf-8` → `403` |
| Diff hygiene (owned files) | `git diff --check -- web/src-tauri/` | **exit 0** · no whitespace/conflict errors |

## Limitations & Next Steps

- **Full `npm run tauri build -- --debug --no-bundle` re-check**: blocked until concurrent owner resolves `web/src/Workspace.tsx:81`.
- **Interactive desktop GUI smoke check not yet run**: launching the built `web/src-tauri/target/debug/sift` binary and clicking through `OpenUI` streaming, `Stop` mid-stream, `AG-UI`, `Sample`, and CSP console cleanliness in WKWebView (`style-src 'self' 'unsafe-inline'`, `img-src 'self' data:`, `connect-src ipc: http://ipc.localhost`) remains to be verified visually once `web/dist/` is freshly rebuilt.
- **No standalone managed backend**: desktop requires the local backend running on `127.0.0.1:8787` (or `SIFT_DESKTOP_BACKEND_PORT`). Revisit bundling/sidecar only if a signed Node/SEA or self-contained backend binary is added.
- **Windows / Linux untested**: macOS arm64 only.
