# sift

Sift traces research claims across papers, recordings and reports. Its central question is **what survives when you remove a source or exclude a measurement that several sources share?**

The planned React Flow editor lets you drag research steps onto a canvas, connect parallel searches, compare their results and save the workflow for a new question.

## Project status

The shared React + Tauri 2 interface includes an interactive, hand-authored K2-18 b example. Switch between all evidence, hiding a paper and excluding the shared observation. Live discovery, automatic verdicts and the workflow editor are pending. [Why use Sift alongside n8n?](docs/WHY-SIFT.md)

## Run the example

Use Node 22.12+ and npm. Desktop development also requires the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
cd web
npm ci
npm run dev
```

Open the URL printed by Vite. For desktop, stop the web dev server and run `npm run tauri dev` from the same directory. Check the web build with `npm run build` and the desktop debug build with `npm run tauri build -- --debug --no-bundle`.

The proposed Track 05 demo follows competing interpretations of telescope observations of K2-18 b.

## Start contributing

1. Read [agent instructions](AGENTS.md) and the [current handoff](docs/HANDOFF.md). Coordinate ownership before editing shared files.
2. Pick a ready task from the [build plan](PLAN.md). T00 covers workspace setup and contracts. T02 covers public source verification and can start independently.
3. Work on a branch, verify your changes and include the task ID, checks and remaining gaps in your pull request. Keep the tracker current.

The [glossary](GLOSSARY.md) and [design decision](docs/adr/0001-evidence-graph.md) define the evidence graph. See the [research brief](deep-research.md), [ideas and custom workflows](ideas.md) and [placement report cases](research.md) for example investigations.
