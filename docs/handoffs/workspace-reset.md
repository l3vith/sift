# Workspace reset state preservation

29 December 2026 · Fix workspace reset state loss · Verified offline and in Chromium

Owned files only:
- `web/src/Workspace.tsx`
- `web/tests/workspace.test.mjs` (new focused regression test)
- `docs/handoffs/workspace-reset.md` (this handoff)

`web/src/App.tsx` and `web/src/Pilot.tsx` were not changed by this task; prior OpenUI edits there were preserved. No backend/Tauri files, manifests, lockfiles, dependencies, commits, pushes, delegations, provider calls or secrets were touched.

## Root cause

`reset(api)` called `api.clear()` then `api.addPanel(...)` for every tab. `api.clear()` removes and disposes every Dockview panel, which unmounts its React portal content. That destroyed `Pilot` state (Sample mode, turns/history, draft, pending question) and `Evidence` state (exclusions), and remounting `Pilot` reverted its mode to the default `OpenUI`.

## Change

- Added `defaultLayout(api): SerializedDockview` in `Workspace.tsx`: one `"default"` group containing `chat`, `workflow`, `knowledge`, `challenge`, active view `chat`, default panel metadata, dimensions from `api.width`/`api.height` clamped to at least 1.
- `reset(api)` now calls `api.fromJSON(defaultLayout(api), { reuseExistingPanels: true })`, matching the Dockview v8.11.1 API docs from Context7 (`/dockview/dockview`). Dockview stages existing panels into temporary groups, clears the old groups, and reopens the same panel instances in the default layout, so React panel content stays mounted and its state survives. It then activates `chat`.
- Only if `fromJSON` throws (invalid-layout recovery fallback), reset falls back to the previous `api.clear()` + `addPanel` path.
- Startup recovery in `onReady` is unchanged: missing/invalid stored layouts still call `reset(api)` and restore the four default tabs.

## Checks run

1. `cd web && npm test` — exit `0`, **24/24 passed**, including 3 new `tests/workspace.test.mjs` cases:
   - reset calls `fromJSON` once with `{ reuseExistingPanels: true }`, never `clear`/`addPanel`, and produces the default single-group layout with all four panels and active `chat`;
   - reset falls back to `clear` + four `addPanel` calls + `setActive("chat")` only when `fromJSON` throws;
   - missing/NaN dimensions clamp to 1.
   - The existing OpenUI test logged `WebSocket server error: Port 24678 is already in use` from an unrelated concurrently running Vite dev server; all tests still passed.
2. `cd web && npm run build` — exit `0` (`tsc && vite build`). Existing non-blocking chunk-size and `use no memo` module-directive warnings remain.
3. **Chromium regression** using Google Chrome for Testing (`/Users/smit/.hermes/tools/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`), run against both the running Vite dev server (`localhost:1420`) and the fresh production preview (`127.0.0.1:4178`):
   - Sample mode → send `chart the evidence` → type unsent draft → Split → Stress test panel → check `Hide Original study` → return to Chat → Reset layout.
   - After reset: one group, `Chat` active; `Sample` still pressed; draft unchanged; Chart turn still present; `Hide Original study` still checked with identical counts; zero non-GET requests during reset.
   - Subsequent send in Sample mode appends a second turn and renders its visualization.
   - Submit a pending question (`what if we remove evidence?`) → Reset layout: pending question turn and option buttons survive; `Sample` still pressed; answering the option after reset appends the fourth turn.
   - Startup recovery reload checks with bogus localStorage (`{not valid json`, `null`, `{foo:"bar"}`, partial layout missing two panels): all restored four default tabs in a single group with `Chat` active and no page/console errors (aside from the existing missing favicon 404).
4. `git diff --check -- web/src/Workspace.tsx web/tests/workspace.test.mjs` — exit `0`.

## Real vs fixture

- Real Chromium browser interaction against actual Dockview React panels on both dev and built bundles.
- No live model/provider calls were made; Sample mode only.
- The preview server started for verification was stopped; no port remains listening.

## Remaining risk

- Normal reset depends on Dockview's `reuseExistingPanels` staging behavior; the destructive fallback remains only for thrown restoration errors. If a future Dockview upgrade changes staging semantics, re-run the browser checks.
- Node test suite has a pre-existing Vite HMR port 24678 warning when another dev server is running; unrelated to this change.
