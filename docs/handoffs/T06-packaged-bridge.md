# T06 packaged desktop bridge

30 December 2026 · Tauri 2 loopback bridge for live research routes; packaged debug smoke checked.

## Scope and routes

The bridge stays inside `web/src-tauri/`. Existing `/api/pilot` and `/api/pilot/openui` behavior remains on its original commands. New command routing is limited to the live research API: proposal, plan patch, approval, execute, run history, run detail, trace, anchor inspection, cancel, and event replay with an optional numeric `after` sequence. Rust validates each method and path independently of the JavaScript shim; IDs are restricted to bounded safe characters, and the only query accepted is `after=<digits>` for events.

The bridge pins all requests to loopback, checks the packaged webview origin for every command, caps request bodies at 1 MiB and JSON responses at 1 MiB, and caps SSE responses at 256 KiB. Event replay uses a cancellable channel and a 300-second idle read timeout; reconnect can request `?after=<sequence>` to resume from a stored event boundary. Existing pilot streaming keeps its 70-second timeout.

## Verification

- `node web/src-tauri/scripts/test-bridge-shim.mjs` — **10/10 passed**; exact routing, encoded IDs, event replay, abort and pilot behavior covered.
- `cargo test --offline --manifest-path web/src-tauri/Cargo.toml` — **13/13 passed**; route allowlist, PATCH forwarding, SSE replay, request bounds, origin check and cancellation covered.
- `cd web && npm run tauri -- build --debug --no-bundle` — exit 0; built `web/src-tauri/target/debug/sift`.
- `git diff --check` — clean.
- `cargo fmt --manifest-path web/src-tauri/Cargo.toml -- --check` could not run because `rustfmt` is not installed for the active toolchain.
- Supervisor launched the packaged debug Sift.app and opened research history: 29 persisted runs loaded. A stored citation link opened `https://arxiv.org/abs/2505.13407#page=2`.
- A new packaged investigation (`run:agent-1d6875df`) completed proposal, plan PATCH, approval and execute. The packaged client received streamed event 1. The investigation remained partial and reported telemetry `sent`.
- In the browser, reconnecting a fresh ResNet investigation (`run:agent-876127ba`) resumed SSE from event ID 2 and delivered the remaining events. Its 6 cited clauses were partial, so this checks transport resume rather than a passed research gate.
- Frontend historical plans are read-only after reopening a saved run. Users must propose a fresh plan and approve it before another run; stale saved plan IDs are not offered for edit, approval or retry.

## Limits

The packaged debug app and live routes were exercised, but full external PDF rendering and media interval seeking were not verified. The Tauri command and channel pattern follows the existing bridge and the official Tauri 2 channel docs ([Calling the Frontend from Rust](https://v2.tauri.app/develop/calling-frontend/)); Context7 was unavailable in the implementation session. The SSE bridge has a finite 300-second quiet-stream limit, so a longer stall requires reconnecting with the last sequence. The browser and packaged live runs above remain partial and do not clear the T04 or T05 gates.
