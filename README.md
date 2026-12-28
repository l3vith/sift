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

Backend tests validate the synthetic snapshots and compare the shared engine's cuts against exhaustive singleton and pair enumeration. The web receipt checker uses the curated browser graph.

The proposed Track 05 demo follows competing interpretations of telescope observations of K2-18 b.

## Start contributing

1. Read [agent instructions](AGENTS.md) and the [current handoff](docs/HANDOFF.md). Coordinate ownership before editing shared files.
2. Pick a ready task from the [build plan](PLAN.md). T00 covers workspace setup and contracts. T02 covers public source verification and can start independently.
3. Work on a branch, verify your changes and include the task ID, checks and remaining gaps in your pull request. Keep the tracker current.

The [glossary](GLOSSARY.md) and [design decision](docs/adr/0001-evidence-graph.md) define the evidence graph. See the [research brief](deep-research.md), [ideas and custom workflows](ideas.md) and [placement report cases](research.md) for example investigations.
