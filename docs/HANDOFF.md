# Build handoff

Planning snapshot · 28 December 2026 · [l3vith/sift](https://github.com/l3vith/sift) · main

**Current milestone:** React + Vite + Tauri 2 shell with a curated React Flow scenario example. No backend, automated discovery, provider integration or workflow builder yet. Read [AGENTS.md](../AGENTS.md) and [PLAN.md](../PLAN.md) first. See the [UI decision](adr/0002-react-tauri.md) and [n8n distinction](WHY-SIFT.md).

**Next implementation assignment:** T00 then T01. First produce a deterministic test where hiding one paper leaves a recorded attribution, excluding one shared transit disables two empirical routes and restoring recovers the baseline. Do this before spending time on canvas styling. T02 source validation can proceed independently. Task IDs are defined in the plan.

| Task | State | Depends on | Owner / output |
|---|---|---|---|
| T00 Workspace and contracts | Frontend scaffold ready, backend and contracts pending | — | Unassigned · manifests, test runner, shared records |
| T01 Evidence engine | Waiting | T00 | Unassigned · route, comparison and cut tests |
| T02 Public evidence pack | Ready | — | Unassigned · verified locators, rights, negatives |
| T03 Source ingestion | Waiting | T00, first T02 example | Unassigned · timed and paged evidence |
| T04 Live planner and trace | Waiting | T00, T03 | Unassigned · real tool loop and baseline |
| T05 Verification and discovery | Waiting | T01, T04 | Unassigned · validated live routes |
| T06 Canvas and source viewer | Curated UI example only | T00 for fixture UI, T05 for live gate | Unassigned · browser workflow |
| T07 Scenario isolation | Waiting | T01, T05, T06 | Unassigned · restore and fresh run |
| T10 React Flow workflow builder | Waiting | T00 for editor, T04 for execution, T07 for cuts | Unassigned · drag, wire, branch, join, save and rerun |
| T08 Evaluation | Ready for label design | T02 for labels, T07 and T10 for full run | Unassigned · paired cases and actual scores |
| T09 Release rehearsal | Waiting | T07, T08 | Unassigned · reproducibility and submission |

## Verified versus open

The papers identify programme 2722 and the reanalysis describes one transit per instrument. Original files are linked in [research](../deep-research.md). No exposure-file comparison. The interview chapter is a lead, not a checked quote. NASA opening frames and its timestamped transcript were inspected during research. Reacquire from the public links. Do not rely on old temporary files. No external publication, team registration or rights clearance established.

## Update template

Date and owner · task and status · changed paths · contract/version changes · exact checks and results · real versus fixture evidence · remaining risk · next task and unblock condition. Keep one current table. Append only short material findings below.

## Frontend baseline

In web/, npm run build and npm run tauri build -- --debug --no-bundle passed on macOS. Chromium smoke check at 1160 and 390 px covered all three fixture states, restore and graph rendering. Desktop runtime and signed installers untested. Replace the display snapshots in src/App.tsx with backend scenarios during T07. Keep a labelled fixture mode for regression testing. No n8n benchmark has been run.
