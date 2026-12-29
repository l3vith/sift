# OpenUI Web Integration Handoff (`T06`)

## Scope & Owned Files

Owned `web/` only plus this handoff file. No backend files, root docs, root lockfiles, or other agents' files were modified. No commits, pushes, or delegations were made.

Changed/added files:
- `web/package.json` & `web/package-lock.json` — added `@openuidev/react-lang` (`^1.4.3`) and `zod` (`^4.6.7`).
- `web/src/openuiProtocol.ts` — pure TypeScript contract client (zero React/DOM imports):
  - `POST /api/pilot/openui` via existing Vite proxy (`/api/pilot` -> `http://127.0.0.1:8787`)
  - Request: `Content-Type: application/json`, `{ input: string, history: string[], libraryPrompt: string }`
  - `history`: Codex-only OpenUI turns, capped to 4 most recent completed/stopped turns, each `<= 4000` chars (excludes `sample` and `agui` turns)
  - `libraryPrompt`: capped `<= 48000` chars
  - Response: `text/plain` UTF-8 chunked raw OpenUI Lang deltas decoded incrementally with `TextDecoder({ stream: true })`, `MAX_STREAM_CHARS = 128000`, `OPENUI_TIMEOUT_MS = 65000`, `AbortController` stop support
  - `formatOpenUIActionMessage`: accepts `BuiltinActionType.ContinueConversation` only; rejects `open_url` and unknown action types
- `web/src/openuiLibrary.tsx` — custom Sift component library built with actual `defineComponent` / `createLibrary` from `@openuidev/react-lang` and `zod/v4`:
  - 19 composable components (DAG-acyclic hierarchy for clean `toJSONSchema()` and prompt generation):
    - Layout: `Stack` (root), `Section`, `Columns`, `MetricRow`
    - Editorial: `Text`, `Callout`, `Quote`
    - Data & visuals: `Metric`, `BarChart` (horizontal/vertical + accessible hidden `<table>`), `LineChart` (SVG multi-series + accessible hidden `<table>`), `BreakdownBar`, `SparkCompare`, `Table`, `Comparison`
    - Sequence: `Timeline`, `Steps`
    - Interactive (user-initiated `ContinueConversation` only): `ChoiceGroup` (single/multi-select), `PreferenceForm` (`select`, `chips`, `checkbox`, `text`), `ActionBar`
  - `SIFT_OPENUI_LIBRARY_PROMPT`: **11,995 chars** (well below 48,000 limit), generated via `siftOpenUILibrary.prompt(...)` with `toolCalls: false`, `bindings: false`, `builtinFunctions: false`, explicit positional-argument syntax rules, unverified/illustrative labeling rules, and two parser-validated multi-component examples.
- `web/src/openui.css` — obsidian hairline editorial styling matching `App.css` (`#070708`/`#0e0e11` surfaces, `#ff9b80` coral accent, tabular numerals, container queries and mobile breakpoints, accessible `:focus-visible` outlines, `.oui-sr-only` table alternative).
- `web/src/Pilot.tsx` & `web/src/pilot.css`:
  - Default mode is now `OpenUI` (live streaming via actual `<Renderer>` from `@openuidev/react-lang` wrapped in `OpenUIErrorBoundary`).
  - Existing offline `Sample` mode and live `AG-UI` evidence tool mode (`/api/pilot`) remain available via the compact `Pilot mode` segmented toggle (`OpenUI` · `AG-UI` · `Sample`).
  - Supports live partial rendering, `Stop` mid-stream (retaining partial output with `Retry`), error/empty/parse-error fallbacks with `Retry`, `Switch to Sample`, and expandable raw output disclosure (`<details>`).
  - Every OpenUI turn displays an honest attribution footer (`Generated UI · unverified unless linked to run evidence`) plus `Inspect sample evidence ↗`.
  - Interactive `ChoiceGroup`, `PreferenceForm`, and `ActionBar` callbacks route user choices back to `POST /api/pilot/openui` with context and lock answered/historical questions cleanly.
- `web/tests/openui.test.mjs` — offline deterministic test suite validating prompt budget/rules, real OpenUI `createParser` validation of every prompt example, real `createStreamingParser` progressive parsing of a streamed mock response, real `<Renderer>` SSR rendering & XSS escaping, split multi-byte UTF-8 decoding, `history` filtering/truncation, payload validation, action allowlist security, abort/HTTP error/size cap handling, and malformed syntax detection.

## Security & Evidence Rules Notes

- Zero `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `Function`, dynamic imports, `iframe`, or external network calls in generated components.
- `toolProvider` is intentionally omitted from `<Renderer>`, and `toolCalls` / `bindings` / `builtinFunctions` are disabled in `library.prompt()`.
- Only `BuiltinActionType.ContinueConversation` is honored on `onAction`; `open_url` and unknown actions are ignored, and actions during streaming are blocked (no auto-actions).
- Generated visuals never claim verification; unverified/illustrative provenance is reinforced both in the prompt and in the persistent per-turn footer.
- All chart/table geometry clamps non-finite/negative numbers and caps item counts.

## Verification Run

Executed in `/Users/smit/Desktop/Projects/hackathon/web`:

1. `npm test` (`node --experimental-strip-types --test tests/*.test.mjs`)
   - Result: **exit 0 — 20 passed, 0 failed** (9 new OpenUI tests + 11 existing pilot/replay/sharedContract/trace tests).
2. `npx tsc --noEmit && npm run build`
   - Result: **exit 0** — clean TypeScript strict check and Vite 8 production build (`dist/assets/index-*.js` built in 321ms).
3. Prompt size & parser check:
   - `SIFT_OPENUI_LIBRARY_PROMPT.length === 11995` (limit: `48000`).
   - Both `SIFT_OPENUI_EXAMPLES` parse with `hasRoot: true` and `errors: []`.

Note: `npm run replay` without a receipt path argument exits with its expected missing-path message; versioned replay tests inside `npm test` all pass.

## Live Integration Next Steps (Manager)

1. Start backend implementing `POST /api/pilot/openui` on `http://127.0.0.1:8787` (existing Vite proxy `/api/pilot` already forwards `/api/pilot/openui`).
2. Confirm live streaming returns `text/plain; charset=utf-8` chunked raw OpenUI Lang without markdown fences.
3. Exercise one fresh prompt in `OpenUI` mode, test `ChoiceGroup`/`PreferenceForm` round-trip back to chat, test `Stop` mid-stream + `Retry`, and confirm `AG-UI` and `Sample` modes continue working on wide split and narrow mobile layouts.
4. No new environment variables are required on the frontend.

## Known Minor Note

- Vite emits its existing non-blocking chunk-size warning (>500 kB) and `react-compiler-runtime` directive note (`"use no memo"`).
