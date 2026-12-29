# sift

Sift traces research claims across papers, recordings and reports. Its central question is **what survives when you remove a source or exclude a measurement that several sources share?**

Start in chat, review the agent’s proposed plan and edit it before approval. Switch to Workflow or Split to follow each fact from its source through the comparison and into the brief, including why a step dropped it.

## Project status

The shared React + Tauri 2 interface includes an interactive, hand-authored K2-18 b example. Approve the sample plan to inspect recorded decisions and evidence scenarios. The TypeScript backend validates versioned investigation snapshots. The shared engine evaluates exclusions and finds minimum cuts up to size two. The Stress test and version 1 receipt checker use the same evaluator. Live planning, search, and durable history remain pending. [Why use Sift alongside n8n?](docs/WHY-SIFT.md)

## Try the evidence test

1. Approve the sample plan. Open Workflow to inspect source access, citation checks and decisions about individual facts.
2. Drag Knowledge graph to a pane edge and resize the divider. Follow both studies to the shared MIRI observation. The list offers the same records on a narrow screen.
3. In Stress test, hide the original paper. One analysis remains available. Restore it, then exclude the shared transit. Both papers remain readable and both analyses require reanalysis.
4. Export the receipt. From `web/`, run `npm run replay -- /path/to/sift-receipt.json` to reproduce the decisions offline. Run `npm test` for regression checks.

[How the workspace and replay work](docs/adr/0004-replayable-workspace.md)

## Local Codex pilot

With a signed-in Codex CLI on PATH, run `cd backend && npm ci && npm run build && npm start` and start the web dev server separately. Open http://localhost:1420. Ask “Which evidence should I exclude? Ask me first.” Choose a reply or type one. The pilot selects a chart, table, dependency view or exclusion simulation. Sift computes values from the curated graph.

Codex mode sends the prompt and up to four recent Codex turns to the signed-in provider. This uses account quota. Switch to Sample for offline interaction. The local development proxy expects backend port 8787. The packaged desktop app has no bundled pilot server.

## Run the example

Use Node 22.12+ and npm. Desktop development also requires the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). Copy `.env.example` to `.env` only when configuring optional live provider keys. Offline contract tests and replay need no credentials.

### Web and desktop frontend

```sh
cd web
npm ci
npm test
npm run build
npm run dev
```

Open the URL printed by Vite. For desktop, stop the web dev server and run `npm run tauri dev` from the same directory. Check the desktop debug build with `npm run tauri build -- --debug --no-bundle`.

### TypeScript backend and shared contracts

```sh
cd backend
npm ci
npm test
npm run build
```

Backend tests validate the synthetic snapshots, compare the shared engine's cuts against exhaustive singleton and pair enumeration, exercise T03 safe fetch/ingestion, exercise the T04 approval-gated research loop and constrained Codex runner, and test Future AGI telemetry export. The web receipt checker uses the curated browser graph.

### T04 / T05 live unseeded research CLI

With a signed-in Codex CLI on `PATH`, propose a draft plan first (no network or model calls) from either a claim/question or a public HTTP(S) URL (e.g., video or paper link), then explicitly approve its `workflowDigest` to run live unseeded public academic retrieval (OpenAlex, arXiv, Crossref), T03 anchored citation verification, passage-grounded primary provenance checks, OpenCode `originMatch.ts` overlap matching, side-by-side comparison, bounded minimum cuts, and linked-only answer synthesis:

```sh
cd backend
npm run research -- propose --question "Your research question" --out ../.local/plan.json
# Or start from a public video/paper URL:
npm run research -- propose --url "https://example.org/watch?v=..." --question "Optional claim" --out ../.local/plan.json

# Run with optional root .env for Future AGI telemetry (never prints secrets):
node --env-file=../.env --experimental-strip-types src/cli.ts run \
  --plan ../.local/plan.json \
  --approve-digest "<sha256:...>" \
  --mode agent \
  --max-docs 4 --max-searches 4 --max-model-calls 10 --deadline-seconds 180

# Inspect the side-by-side comparison, origin matches, cuts, and unknowns:
npm run research -- compare --run-id "<run:agent-...>"

# Inspect the prose-free redacted trace:
npm run research -- trace --run-id "<run:agent-...>"
```

Runs save private `run.json`, compiled `snapshot.json` (when valid), and allowlisted prose-free `trace.redacted.json` under `.local/runs/<runId>/` (`0o600`). When `FI_API_KEY`, `FI_SECRET_KEY`, and `FI_PROJECT_NAME` are unset, telemetry reports `missing_credentials` and the T04 gate reports `blocked`. See [docs/handoffs/T04.md](docs/handoffs/T04.md) and [docs/handoffs/T05.md](docs/handoffs/T05.md).

The proposed Track 05 demo follows competing interpretations of telescope observations of K2-18 b.

## Start contributing

1. Read [agent instructions](AGENTS.md) and the [current handoff](docs/HANDOFF.md). Coordinate ownership before editing shared files.
2. Pick a ready task from the [build plan](PLAN.md). T00 covers workspace setup and contracts. T02 covers public source verification and can start independently.
3. Work on a branch, verify your changes and include the task ID, checks and remaining gaps in your pull request. Keep the tracker current.

The [glossary](GLOSSARY.md) and [design decision](docs/adr/0001-evidence-graph.md) define the evidence graph. See the [research brief](deep-research.md), [ideas and custom workflows](ideas.md) and [placement report cases](research.md) for example investigations.
